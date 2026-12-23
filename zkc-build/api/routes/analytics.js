const router = require('express').Router();
const pool = require('../db');
const auth = require('../middleware/auth');

const SALE_FILTER = "o.status IN ('confirmed','shipped','delivered') AND (o.payment_status='paid' OR o.payment_method='cod')";
function periodStart(period) {
  const now=new Date();
  if (period === 'month') return new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),1));
  const days=period==='7d'?7:period==='90d'?90:30;
  return new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()-(days-1)));
}
function csvCell(value) { let text=String(value??'');if(/^[\s\u0000-\u001f]*[=+@-]/.test(text))text="'"+text;return /[",\r\n]/.test(text)?'"'+text.replace(/"/g,'""')+'"':text; }
async function revenueRows(storeId,period) {
  const start=periodStart(period);
  const {rows}=await pool.query(`SELECT DATE(o.created_at) AS date,COUNT(*)::int AS orders,
      COALESCE(SUM(o.total_amount),0)::numeric AS gross_collected
    FROM orders o WHERE o.store_id=$1 AND o.created_at>=$2 AND ${SALE_FILTER}
    GROUP BY DATE(o.created_at) ORDER BY date`,[storeId,start]);
  const byDate=new Map(rows.map(row=>[row.date instanceof Date?row.date.toISOString().slice(0,10):String(row.date).slice(0,10),row]));
  const end=Date.UTC(new Date().getUTCFullYear(),new Date().getUTCMonth(),new Date().getUTCDate());
  const complete=[];
  for(let day=start.getTime();day<=end;day+=86400000){
    const date=new Date(day).toISOString().slice(0,10),row=byDate.get(date);
    complete.push(row||{date,orders:0,gross_collected:0});
  }
  return complete;
}

router.get('/dashboard',auth,async(req,res)=>{
  try{
    const sid=req.user.store_id;
    if(!sid)return res.status(404).json({error:'Store not found'});
    const last30=periodStart('30d');
    const [revenue,orders,customers,products,recentOrders,topProducts]=await Promise.all([
      pool.query(`SELECT COALESCE(SUM(o.total_amount),0)::numeric AS total,
          COALESCE(SUM(CASE WHEN o.created_at>=$2 THEN o.total_amount ELSE 0 END),0)::numeric AS last_30d
        FROM orders o WHERE o.store_id=$1 AND ${SALE_FILTER}`,[sid,last30]),
      pool.query(`SELECT COUNT(*)::int AS total,COUNT(CASE WHEN o.created_at>=$2 THEN 1 END)::int AS last_30d
        FROM orders o WHERE o.store_id=$1 AND ${SALE_FILTER}`,[sid,last30]),
      pool.query(`SELECT COUNT(DISTINCT COALESCE(NULLIF(o.customer_email,''),NULLIF(o.customer_phone,'')))::int AS total
        FROM orders o WHERE o.store_id=$1 AND ${SALE_FILTER}`,[sid]),
      pool.query('SELECT COUNT(*)::int AS total,COUNT(CASE WHEN active THEN 1 END)::int AS active FROM products WHERE store_id=$1',[sid]),
      pool.query(`SELECT id,order_number,customer_name,total_amount,status,created_at FROM orders o WHERE store_id=$1 AND ${SALE_FILTER} ORDER BY created_at DESC LIMIT 5`,[sid]),
      pool.query(`SELECT p.id,p.name,COALESCE(SUM(CASE WHEN ${SALE_FILTER} THEN oi.quantity ELSE 0 END),0)::int AS units_sold,
          COALESCE(SUM(CASE WHEN ${SALE_FILTER} THEN oi.quantity*oi.price ELSE 0 END),0)::numeric AS gross_collected
        FROM products p LEFT JOIN order_items oi ON oi.product_id=p.id
        LEFT JOIN orders o ON o.id=oi.order_id AND o.store_id=p.store_id
        WHERE p.store_id=$1 GROUP BY p.id ORDER BY units_sold DESC,gross_collected DESC LIMIT 5`,[sid])
    ]);
    res.json({revenue:revenue.rows[0],orders:orders.rows[0],customers:customers.rows[0],products:products.rows[0],recentOrders:recentOrders.rows,topProducts:topProducts.rows,
      definitions:{revenue:'Collected order total, including GST and shipping; excludes pending, canceled, returned, and refunded orders. COD orders are included after confirmation.',customers:'Distinct customer email, falling back to phone, on qualifying paid or COD orders.'}});
  }catch(e){res.status(500).json({error:'Unable to load store analytics'});}
});

router.get('/revenue',auth,async(req,res)=>{
  try{
    const period=['7d','30d','90d','month'].includes(req.query.period)?req.query.period:'30d';
    const chart=await revenueRows(req.user.store_id,period);
    const label={ '7d':'Gross collected over the last 7 days','30d':'Gross collected over the last 30 days','90d':'Gross collected over the last 90 days',month:'Gross collected this calendar month' }[period];
    res.json({chart,period,label,metric:'Gross collected in INR, including GST and shipping; paid Razorpay and confirmed COD orders only.'});
  }catch(e){res.status(500).json({error:'Unable to load revenue report'});}
});

router.get('/compare',auth,async(req,res)=>{
  try{
    const period=['7d','30d','90d','month'].includes(req.query.period)?req.query.period:'30d',now=new Date(),currentStart=periodStart(period),previousStart=new Date(currentStart.getTime()-(now.getTime()-currentStart.getTime()));
    const phoneDigits=pool.dialect==='mysql'?"REGEXP_REPLACE(o.customer_phone,'[^0-9]','')":"regexp_replace(o.customer_phone,'[^0-9]','','g')",customerKey=`COALESCE(NULLIF(lower(o.customer_email),''),NULLIF(${phoneDigits},''))`;
    const {rows:[row]}=await pool.query(`SELECT
        COUNT(CASE WHEN o.created_at>=$3 THEN 1 END)::int AS current_orders,
        COALESCE(SUM(CASE WHEN o.created_at>=$3 THEN o.total_amount ELSE 0 END),0)::numeric AS current_revenue,
        COUNT(DISTINCT CASE WHEN o.created_at>=$3 THEN ${customerKey} END)::int AS current_customers,
        COUNT(CASE WHEN o.created_at>=$2 AND o.created_at<$3 THEN 1 END)::int AS previous_orders,
        COALESCE(SUM(CASE WHEN o.created_at>=$2 AND o.created_at<$3 THEN o.total_amount ELSE 0 END),0)::numeric AS previous_revenue,
        COUNT(DISTINCT CASE WHEN o.created_at>=$2 AND o.created_at<$3 THEN ${customerKey} END)::int AS previous_customers
      FROM orders o WHERE o.store_id=$1 AND o.created_at>=$2 AND ${SALE_FILTER}`,[req.user.store_id,previousStart,currentStart]);
    const current={orders:Number(row.current_orders)||0,revenue:Number(row.current_revenue)||0,customers:Number(row.current_customers)||0},previous={orders:Number(row.previous_orders)||0,revenue:Number(row.previous_revenue)||0,customers:Number(row.previous_customers)||0};
    current.aov=current.orders?current.revenue/current.orders:0;previous.aov=previous.orders?previous.revenue/previous.orders:0;
    const metrics=['revenue','orders','customers','aov'],changes={};for(const metric of metrics){const delta=current[metric]-previous[metric];changes[metric]={delta,percent:previous[metric]?(delta/previous[metric])*100:null};}
    res.json({period,current,previous,changes,comparison_label:'previous equal-length period',definition:'Both periods use qualifying paid Razorpay and confirmed COD orders. The selected period is compared with the immediately preceding interval of equal duration.'});
  }catch(e){res.status(500).json({error:'Unable to compare analytics periods'});}
});

router.get('/customers/cohorts',auth,async(req,res)=>{
  try{
    const period=['7d','30d','90d','month'].includes(req.query.period)?req.query.period:'30d',start=periodStart(period);
    const phoneDigits=pool.dialect==='mysql'?"REGEXP_REPLACE(o.customer_phone,'[^0-9]','')":"regexp_replace(o.customer_phone,'[^0-9]','','g')";
    const identity=`COALESCE(NULLIF(lower(o.customer_email),''),NULLIF(${phoneDigits},''))`;
    const {rows:[cohort]}=await pool.query(`SELECT COUNT(*)::int AS buyers,
        COALESCE(SUM(CASE WHEN customer_first.first_order_at>=$2 THEN 1 ELSE 0 END),0)::int AS new_customers,
        COALESCE(SUM(CASE WHEN customer_first.first_order_at<$2 THEN 1 ELSE 0 END),0)::int AS returning_customers,
        COALESCE(SUM(CASE WHEN customer_first.first_order_at>=$2 THEN period_data.period_revenue ELSE 0 END),0)::numeric AS new_customer_revenue,
        COALESCE(SUM(CASE WHEN customer_first.first_order_at<$2 THEN period_data.period_revenue ELSE 0 END),0)::numeric AS returning_customer_revenue
      FROM (SELECT ${identity} AS customer_key,SUM(o.total_amount) AS period_revenue FROM orders o
        WHERE o.store_id=$1 AND o.created_at>=$2 AND ${SALE_FILTER} AND (o.customer_email IS NOT NULL OR o.customer_phone IS NOT NULL)
        GROUP BY ${identity}) period_data
      JOIN (SELECT ${identity} AS customer_key,MIN(o.created_at) AS first_order_at FROM orders o
        WHERE o.store_id=$1 AND ${SALE_FILTER} AND (o.customer_email IS NOT NULL OR o.customer_phone IS NOT NULL)
        GROUP BY ${identity}) customer_first ON customer_first.customer_key=period_data.customer_key`,[req.user.store_id,start]);
    const buyers=Number(cohort.buyers)||0,returning=Number(cohort.returning_customers)||0;
    res.json({period,...cohort,buyers,new_customers:Number(cohort.new_customers)||0,returning_customers:returning,new_customer_revenue:Number(cohort.new_customer_revenue)||0,returning_customer_revenue:Number(cohort.returning_customer_revenue)||0,repeat_rate:buyers?returning/buyers:0,definition:'New customers placed their first qualifying paid Razorpay or confirmed COD order during the selected period. Returning customers placed at least one qualifying order during the period and had a qualifying order before it.'});
  }catch(e){res.status(500).json({error:'Unable to load customer cohorts'});}
});

async function attributionReport(storeId,period){
  const start=periodStart(period);
  const source="COALESCE(NULLIF(o.attribution_source,''),'not_recorded')",medium="COALESCE(NULLIF(o.attribution_medium,''),'')",campaign="COALESCE(NULLIF(o.attribution_campaign,''),'')",content="COALESCE(NULLIF(o.attribution_content,''),'')";
  const {rows}=await pool.query(`SELECT ${source} AS source,${medium} AS medium,${campaign} AS campaign,${content} AS content,
      COUNT(*)::int AS orders,COALESCE(SUM(o.total_amount),0)::numeric AS gross_collected
    FROM orders o WHERE o.store_id=$1 AND o.created_at>=$2 AND ${SALE_FILTER}
    GROUP BY ${source},${medium},${campaign},${content} ORDER BY gross_collected DESC,orders DESC LIMIT 1000`,[storeId,start]);
  const total=rows.reduce((sum,row)=>sum+Number(row.orders||0),0);
  return rows.map(row=>({...row,orders:Number(row.orders)||0,gross_collected:Number(row.gross_collected)||0,order_share:total?Number(row.orders)/total:0}));
}
router.get('/shipping-costs',auth,async(req,res)=>{
  try{
    const period=['7d','30d','90d','month'].includes(req.query.period)?req.query.period:'30d';
    const {rows:[summary]}=await pool.query(`SELECT COUNT(*)::int AS qualifying_orders,
        COALESCE(SUM(o.shipping_amount),0)::numeric AS shipping_charged,
        COALESCE(SUM(CASE WHEN packages.package_count>0 THEN packages.known_cost ELSE o.actual_shipping_cost END),0)::numeric AS actual_carrier_cost_recorded,
        COALESCE(SUM(CASE WHEN packages.package_count>0 THEN packages.package_count WHEN o.status IN ('shipped','delivered') THEN 1 ELSE 0 END),0)::int AS shipment_units,
        COALESCE(SUM(CASE WHEN packages.package_count>0 THEN packages.costed_packages WHEN o.status IN ('shipped','delivered') AND o.actual_shipping_cost IS NOT NULL THEN 1 ELSE 0 END),0)::int AS costed_units
      FROM orders o
      LEFT JOIN LATERAL (SELECT COUNT(*)::int AS package_count,COUNT(actual_shipping_cost)::int AS costed_packages,COALESCE(SUM(actual_shipping_cost),0)::numeric AS known_cost
        FROM order_fulfillments f WHERE f.order_id=o.id AND f.store_id=o.store_id) packages ON TRUE
      WHERE o.store_id=$1 AND o.created_at>=$2 AND ${SALE_FILTER}`,[req.user.store_id,periodStart(period)]);
    const row=summary||{},costed=Number(row.costed_units)||0,units=Number(row.shipment_units)||0,charged=Number(row.shipping_charged)||0,actual=Number(row.actual_carrier_cost_recorded)||0;
    res.json({period,qualifying_orders:Number(row.qualifying_orders)||0,shipping_charged:charged,actual_carrier_cost_recorded:actual,shipping_contribution_recorded:charged-actual,shipment_units:units,costed_units:costed,cost_coverage:units?costed/units:0,definition:'Shipping charged comes from qualifying paid Razorpay or confirmed COD orders. Carrier cost includes only amounts entered for orders or packages; missing costs are excluded, so contribution is partial until cost coverage is complete.'});
  }catch(e){res.status(500).json({error:'Unable to load shipping cost reconciliation'});}
});

router.get('/attribution',auth,async(req,res)=>{
  try{const period=['7d','30d','90d','month'].includes(req.query.period)?req.query.period:'30d';res.json({period,rows:await attributionReport(req.user.store_id,period),definition:'Source, medium, and campaign are captured at checkout from UTM parameters or the external referring hostname; new orders without a referral are marked direct. Older orders without captured attribution are marked not recorded. Revenue includes only qualifying paid Razorpay and confirmed COD orders.'});}
  catch(e){res.status(500).json({error:'Unable to load order attribution'});}
});
router.get('/attribution.csv',auth,async(req,res)=>{
  try{const period=['7d','30d','90d','month'].includes(req.query.period)?req.query.period:'30d',rows=await attributionReport(req.user.store_id,period);const content=[['Source','Medium','Campaign','Content','Qualifying orders','Gross collected (INR)','Order share'],...rows.map(row=>[row.source,row.medium,row.campaign,row.content,row.orders,row.gross_collected,(row.order_share*100).toFixed(1)+'%'])].map(row=>row.map(csvCell).join(',')).join('\r\n');res.set('Content-Type','text/csv; charset=utf-8').set('Content-Disposition',`attachment; filename="zkcommerce-attribution-${period}.csv"`).send('\uFEFF'+content);}
  catch(e){res.status(500).json({error:'Unable to export order attribution'});}
});

router.get('/export.csv',auth,async(req,res)=>{
  try{
    const period=['7d','30d','90d','month'].includes(req.query.period)?req.query.period:'30d';
    const rows=await revenueRows(req.user.store_id,period);
    const content=[['Date','Qualifying orders','Gross collected (INR, includes GST and shipping)'],...rows.map(row=>[row.date,Number(row.orders),Number(row.gross_collected)])].map(row=>row.map(csvCell).join(',')).join('\r\n');
    res.set('Content-Type','text/csv; charset=utf-8').set('Content-Disposition',`attachment; filename="zkcommerce-revenue-${period}.csv"`).send('\uFEFF'+content);
  }catch(e){res.status(500).json({error:'Unable to export revenue report'});}
});

module.exports=router;
