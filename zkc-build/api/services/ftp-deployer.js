// FTP / FTPS deployment with a versioned remote backup before files are replaced.
// Uses basic-ftp so credentials never pass through a shell.
const fs = require('fs');
const os = require('os');
const path = require('path');
const ftp = require('basic-ftp');

async function connect(cfg) {
  const client = new ftp.Client(30000);
  await client.access({ host: cfg.host, port: Number(cfg.port) || 21, user: cfg.user, password: cfg.password, secure: !!cfg.secure,
    secureOptions: { rejectUnauthorized: false } });
  return client;
}

function friendlyError(e) {
  const msg = String(e && e.message || e);
  if (/530/.test(msg)) return 'Login rejected (530). Check the FTP username and password — GoDaddy FTP users look like user@yourdomain.com.';
  if (/ENOTFOUND|EAI_AGAIN/.test(msg)) return 'FTP host not found. Check the host name (e.g. ftp.yourdomain.com or the server IP).';
  if (/ECONNREFUSED/.test(msg)) return 'Connection refused. Check the FTP port (usually 21).';
  if (/ETIMEDOUT|Timeout/i.test(msg)) return 'Connection timed out. The host may block FTP from this network, or try toggling FTPS.';
  if (/550/.test(msg)) return 'Remote folder not accessible (550): ' + msg;
  return msg;
}

async function testConnection(cfg) {
  const client = await connect(cfg);
  try { const home = await client.pwd(); let exists = true, entries = 0; try { entries = (await client.list(cfg.path)).length; } catch (_) { exists = false; } return { home, path: cfg.path, path_exists: exists, entries }; }
  finally { client.close(); }
}

function shouldSkip(rel, isDir, skipEnv) {
  const top = rel.split('/')[0];
  if (isDir && rel === 'database') return true;
  if (!isDir && !rel.includes('/') && /\.(md|sql|zip)$/i.test(rel)) return true;
  if (!isDir && skipEnv && path.posix.basename(rel) === '.env') return true;
  return top === 'node_modules';
}

function localFiles(localDir, skipEnv) {
  const files=[];
  function walk(dir, rel) {
    for (const entry of fs.readdirSync(dir,{withFileTypes:true})) {
      const child=rel?rel+'/'+entry.name:entry.name;
      if(shouldSkip(child,entry.isDirectory(),skipEnv))continue;
      const full=path.join(dir,entry.name);
      if(entry.isDirectory())walk(full,child); else files.push({rel:child,full});
    }
  }
  walk(localDir,'');
  return files;
}

const remoteJoin=(...parts)=>path.posix.normalize(parts.filter(Boolean).join('/'));
async function fileExists(client, remotePath) {
  const dir=path.posix.dirname(remotePath), name=path.posix.basename(remotePath);
  try { return (await client.list(dir)).some(item=>item.name===name&&!item.isDirectory); } catch (_) { return false; }
}

async function protectBackupDirectory(client, backupRoot, tempDir) {
  await client.ensureDir(backupRoot);
  const apache=path.join(tempDir,'backup.htaccess'),iis=path.join(tempDir,'backup.web.config');
  fs.writeFileSync(apache,'Options -Indexes\n<IfModule mod_authz_core.c>\nRequire all denied\n</IfModule>\n<IfModule !mod_authz_core.c>\nDeny from all\n</IfModule>\n');
  fs.writeFileSync(iis,'<?xml version="1.0" encoding="UTF-8"?><configuration><system.webServer><security><authorization><remove users="*" roles="" verbs=""/><add accessType="Deny" users="*"/></authorization></security></system.webServer></configuration>');
  await client.uploadFrom(apache,remoteJoin(backupRoot,'.htaccess'));
  await client.uploadFrom(iis,remoteJoin(backupRoot,'web.config'));
}

async function restoreWithClient(client,cfg,backup,{files,tempDir}) {
  const base=cfg.path||'/';
  for(const item of files){
    const target=remoteJoin(base,item.path);
    if(item.existed){
      const source=remoteJoin(backup.remote_path,item.path),local=path.join(tempDir,...item.path.split('/'));
      await fs.promises.mkdir(path.dirname(local),{recursive:true});
      await client.downloadTo(local,source);
      await client.ensureDir(path.posix.dirname(target));
      await client.uploadFrom(local,target);
    } else if(await fileExists(client,target)) await client.remove(target);
  }
}

async function uploadDirectory(cfg, localDir, { skipEnv = false, backupId } = {}) {
  if(!backupId||!/^[a-z0-9][a-z0-9._-]{4,99}$/i.test(backupId))throw new Error('A safe release backup ID is required.');
  const files=localFiles(localDir,skipEnv),client=await connect(cfg),tempDir=await fs.promises.mkdtemp(path.join(os.tmpdir(),'zkc-ftp-release-'));
  const base=cfg.path||'/';
  const backupRoot=remoteJoin(base,'.zkcommerce-backups',backupId);
  const backup={id:backupId,remote_path:backupRoot};
  const manifest=[];
  let bytes=0;
  try {
    await protectBackupDirectory(client,backupRoot,tempDir);
    // Capture all files before changing any target file so a backup failure is non-destructive.
    for(const item of files){
      const target=remoteJoin(base,item.rel),existed=await fileExists(client,target);
      manifest.push({path:item.rel,existed});
      if(existed){
        const local=path.join(tempDir,'source',...item.rel.split('/'));
        await fs.promises.mkdir(path.dirname(local),{recursive:true});
        await client.downloadTo(local,target);
        const backupFile=remoteJoin(backupRoot,item.rel);
        await client.ensureDir(path.posix.dirname(backupFile));
        await client.uploadFrom(local,backupFile);
        bytes+=fs.statSync(local).size;
      }
    }
    const manifestFile=path.join(tempDir,'manifest.json');
    fs.writeFileSync(manifestFile,JSON.stringify({id:backupId,created_at:new Date().toISOString(),files:manifest},null,2));
    await client.uploadFrom(manifestFile,remoteJoin(backupRoot,'manifest.json'));
    for(const item of files){
      const target=remoteJoin(base,item.rel);
      await client.ensureDir(path.posix.dirname(target));
      await client.uploadFrom(item.full,target);
    }
    return {files:files.length,bytes:files.reduce((sum,item)=>sum+fs.statSync(item.full).size,0),remote_path:cfg.path,backup_id:backupId,backup_remote_path:backupRoot,backed_up_file_count:manifest.filter(item=>item.existed).length,created_file_count:manifest.filter(item=>!item.existed).length,backup_bytes:bytes,backup_files:manifest};
  } catch(error) {
    if(manifest.length===files.length){
      try { await restoreWithClient(client,cfg,backup,{files:manifest,tempDir:path.join(tempDir,'restore')}); }
      catch(restoreError){error.message+='; automatic restore also failed: '+friendlyError(restoreError);error.restore_failed=true;}
    }
    throw error;
  } finally { client.close(); await fs.promises.rm(tempDir,{recursive:true,force:true}); }
}

async function restoreDirectory(cfg, backup) {
  if(!backup||!backup.id||!backup.remote_path)throw new Error('Backup record is incomplete.');
  const client=await connect(cfg),tempDir=await fs.promises.mkdtemp(path.join(os.tmpdir(),'zkc-ftp-restore-'));
  try {
    const manifestPath=remoteJoin(backup.remote_path,'manifest.json'),manifestFile=path.join(tempDir,'manifest.json');
    await client.downloadTo(manifestFile,manifestPath);
    const saved=JSON.parse(await fs.promises.readFile(manifestFile,'utf8'));
    if(saved.id!==backup.id||!Array.isArray(saved.files))throw new Error('Remote backup manifest did not match the selected backup.');
    await restoreWithClient(client,cfg,backup,{files:saved.files,tempDir:path.join(tempDir,'restore')});
    return {restored_file_count:saved.files.length,backup_id:backup.id,remote_path:cfg.path};
  } finally {client.close();await fs.promises.rm(tempDir,{recursive:true,force:true});}
}

module.exports = { testConnection, uploadDirectory, restoreDirectory, friendlyError };
