function sales(body, products, inventory, execution, now = new Date()) {
  const clean = value => typeof value === 'string' ? value.trim().replace(/\s+/g,' ') : '';
  const stop = (status, message) => ({ success:false, status, message });
  const key = clean(body.product).toLowerCase();
  const matches = products.filter(row => [row.product_id,row.product_name].some(x => clean(x).toLowerCase() === key));
  if (!key || matches.length !== 1) return stop('PRODUCT', 'Which product would you like? ' + products.map(x=>x.product_name).join(', '));
  const p = matches[0];
  const rows = inventory.filter(row=>row.product_id === p.product_id);
  const stock = Number(rows[0]?.available_stock);
  const numeric = v => ['number','string'].includes(typeof v) && /^\d+(?:\.\d{1,2})?$/.test(String(v).trim());
  const min = Number(p.min_order_qty), price = Number(p.unit_price);
  if (rows.length !== 1 || !clean(p.unit) || !clean(p.product_name) ||
      ![p.unit_price,p.min_order_qty,rows[0].available_stock].every(numeric) ||
      !Number.isSafeInteger(stock) || stock < 0 || !Number.isSafeInteger(min) || min < 1 ||
      !Number.isSafeInteger(Math.round(price*100)) || price <= 0)
    return stop('UNVERIFIED','We need to check the current price and stock with our team.');
  if (stock < min) return stop('UNAVAILABLE',p.product_name+' is currently unavailable. Would you like another product?');
  const qty = Number(body.quantity);
  const unit = p.unit.toLowerCase();
  const label = unit === 'kg' || qty === 1 ? unit : unit === 'box' ? 'boxes' : unit + 's';
  if (!['number','string'].includes(typeof body.quantity) || !/^\d+$/.test(String(body.quantity).trim()) || !Number.isSafeInteger(qty) || qty < min || qty > stock)
    return stop('QUANTITY','For '+p.product_name+', choose a whole quantity from '+min+' to '+stock+' '+label+'. How many would you like?');
  const paise = qty*Math.round(price*100);
  if (!Number.isSafeInteger(paise)) return stop('UNVERIFIED','Please request a manual price check.');
  const total = paise/100;
  const money = n => 'INR '+n.toLocaleString('en-IN',{maximumFractionDigits:2});
  const item = p.product_name+' · '+qty+' '+label+' × '+money(price)+' = '+money(total);
  const line = 'Estimate · '+item+' before taxes and delivery. Stock is not reserved.';
  const base = {success:true,product:p.product_name,product_id:p.product_id,quantity:qty,unit,unit_price:price,total_amount:total,currency:'INR'};
  const billing = clean(body.billing);
  if (!billing || /^(none|preview|null|skip|undefined)$/i.test(billing)) return {...base,status:'ESTIMATE',message:line+' Would you like a written quotation?'};
  const [action,name,gst,city,amount,...extra] = billing.split('|').map(clean);
  if (action !== 'QUOTE' || extra.length || !amount) return stop('REVIEW','Please review the quotation details before I create it.');
  if (!name || !/^[\p{L}\p{M}][\p{L}\p{M} .&’'()0-9-]{1,79}$/u.test(name)) return stop('NAME','What name or business name should I put on the quotation?');
  const gstin = (gst || '').toUpperCase();
  if (gstin !== 'SKIP' && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][A-Z0-9]Z[A-Z0-9]$/.test(gstin)) return stop('GSTIN','Please check the 15-character GSTIN or reply Skip.');
  if (!city || !/^[\p{L}\p{M}0-9 .()-]{2,60}$/u.test(city)) return stop('CITY','Which city is this for, or will you collect it?');
  if (!numeric(amount) || Number(amount)!==total) return stop('PRICE_CHANGED',line+' Please confirm the updated amount.');
  if (execution == null || !String(execution).trim() || !Number.isFinite(now.getTime()))
    return stop('UNVERIFIED','Please request a manual quotation check.');
  const id = 'QT-'+now.getTime()+'-'+execution;
  const until = new Date(now.getTime()+86400000);
  const expiry = until.toLocaleString('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'})+' IST';
  const message = ['Matrix co. | Quotation '+id,name+' · '+city,gstin==='SKIP'?'':'GSTIN ending '+gstin.slice(-4),item,'Subtotal before taxes and delivery: '+money(total),'Valid until '+expiry+'. Stock is not reserved.','Would you like to request an order or change something?'].filter(Boolean).join('\n');
  return {...base,status:'GENERATED',quotation_id:id,customer_name:name,city,gstin:gstin==='SKIP'?null:gstin,created_at:now.toISOString(),valid_until:until.toISOString(),message};
}
module.exports = sales;

