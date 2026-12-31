"""Normalize the owner's snapshot before running pack.mjs. Raw archives stay outside the repository."""
import json,sys,csv,glob,os,re,collections,datetime,pathlib
root=pathlib.Path(sys.argv[1]);a=root/'archive'
def rows(f):return list(csv.DictReader(open(f,encoding='utf-8-sig')))
def read(f):return json.load(open(f))
def muse(table):return read(next(root.glob('original/*/data/'+table+'.json')))
def ms(s):return round(datetime.datetime.fromisoformat(s.replace('Z','+00:00')).timestamp()*1000) if s else None
def valid(s):return bool(re.fullmatch(r'(?:\d{6}|\d{10})',str(s)))
def product(s,source):
 return products.setdefault(s,dict(sku=s,name=None,brand=None,dept=None,model=None,internet=None,upc=None,image='/photos/'+s+'.jpg' if os.path.isfile('public/photos/'+s+'.jpg') else None,source=source,priority=0,link=None,online=None,webAt=None,valid=0))
def upc(v):
 return v and re.fullmatch(r'\d{12,14}|\d{8}',v) and sum(int(d)*(3 if i%2 else 1)for i,d in enumerate(v[::-1]))%10==0
def extra(p,**kv):
 for k,v in kv.items():
  if v:p[k]=v
products={}; web=[]; checks=[]; refs=[]; scanner=rows(next(a.glob('penny_new*csv'))); old=read(a/'MAC7/data/December-26.json')
for s in (a/'HD-Master-5431.txt').read_text().splitlines():
 assert valid(s);product(s,'HD Master · Dec 30')
assert len(products)==5431
for s in (a/'HD-Priority-160.txt').read_text().splitlines():products[s]['priority']=1
for d in rows(a/'HD-Sources.csv'):products[d['Store SKU']]['source']=d['Evidence']+' · '+d['Source']
for x in muse('skus')+muse('deals'):
 s=x['sku']
 if not valid(s):continue
 p=product(s,x['source'][:180])
 extra(p,name=x['name'],internet=x.get('item_id') if re.fullmatch(r'\d{9}',str(x.get('item_id'))) else None,upc=x['upc'] if upc(x.get('upc')) else None)
 if 'status' in x:
  src=x['source']; success=src.startswith('Confirmed penny');negative=src.startswith('Not penny at this store — rang normal price')
  if success or negative or x['status'] in ('not_found','found'):
   date=re.search(r'Dec (\d+) 2026',src) if success or negative else None
   checks.append(dict(id='muse-'+str(x['id']),sku=s,store=x['store'],at=None,day=('2026-12-'+date[1]) if date else '',outcome='cent' if success else 'other' if negative else 'found' if x['status']=='found' else 'miss',price=1 if success else None,note=src[:400] if success or negative else 'Legacy '+x['status']+' mark. Visit date unknown.',file=None,legacy=1,forecast=None))
  if x.get('stock_source')=='pickup_anchor' and x.get('stock_location_id')==x['store'] and x['stock_updated_at']:
   refs.append(dict(id='inv-'+str(x['id']),sku=s,store=x['store'],at=ms(x['stock_updated_at']),qty=x['stock_qty'],status=x['availability'],source='Tracker · pickup anchor'))
for d in old+scanner:
 p=product(d['sku'],'PennyTool')
 extra(p,name=d.get('name'),internet=d.get('itemId') if re.fullmatch(r'\d{9}',str(d.get('itemId'))) else None,dept={'light':'Lighting','faucet':'Plumbing'}.get(d.get('category')),valid=1 if d.get('name') and d.get('itemId') else None)
for d in read(root/'oldcatalog.json')['records']:
 if d['retailer']!='homedepot':continue
 s=d.get('sku')
 web.append(dict(id=d['id'],sku=s,kind='web',code=d['identifier'],at=ms(d['observedAt']),source='MAC Clearance Intelligence',payload=json.dumps(d,separators=(',',':'))))
 if valid(s):
  p=product(s,'MAC Clearance Intelligence')
  if p['internet'] and p['internet']!=d['identifier']:continue
  extra(p,name=d['name'],brand=d['brand'],dept=d['category'],internet=d['identifier'],model=d.get('model'),online=d['price'],webAt=ms(d['observedAt']),link=d['link'],valid=1)
for p in products.values():
 if p['internet'] and not p['link']:p['link']='https://www.homedepot.com/p/'+p['internet']
for d in muse('feed'):
 if d.get('sku') and valid(d['sku']):web.append(dict(id='report-'+str(d['id']),sku=d['sku'],kind='report',code=d['sku'],at=ms(d['created_at']),source=d['source'],payload=d['title']+' · '+d['detail']))
context=[]
for d in muse('price_observations'):
 context.append(dict(id='muse-history-'+str(d['id']),sku=d['sku'],store=d['store'],at=ms(d['observed_at']),source='Tracker history',local=None,base=d['msrp_cents'],online=None,flag=0,aisle=None,bay=None,qty=None,stock=None,status='ARCHIVE',note=(d['source']+' · legacy stage '+d['stage']+' · raw clearance cents '+str(d['clearance_cents']))[:450],trust='context'))
stores=[]
directory=root/'geodata/hd2026.csv'
for s in rows(directory if directory.exists() else root/'geodata/hd.csv'):
 stores.append(dict(store=s['store_id'].zfill(4),name=s['store_name'].split(',')[0].strip(),address=s['street'],city=s['city'],state=s['state'],zip=s['zip'].zfill(5),lat=float(s['latitude']),lon=float(s['longitude']),hours=s.get('hours') or None,link=s['store_details'] if s['store_details'].startswith('https://') else 'https://www.homedepot.com'+s['store_details'],source='Directory 2026' if directory.exists() else 'Stiles 2024'))
assert len(stores)==len(set(i['store'] for i in stores))
print(len(stores),'stores',len(checks),collections.Counter(x['outcome']for x in checks),len(products),'catalog')
os.makedirs('work',exist_ok=True)
json.dump(dict(products=list(products.values()),stores=stores,verifications=checks,discovery_history=web,price_observations=context,inventory_observations=refs,scanner=scanner,old=old),open('work/inputs.json','w'),separators=(',',':'))
