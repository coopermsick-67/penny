import shapefile,json,math,collections
from shapely.geometry import LineString,box
out=collections.defaultdict(list)
for file in ['usa','state','39','21','18']:
 d=shapefile.Reader(file+'.zip')
 for r in d.iterShapeRecords():
  a=r.shape
  cuts=list(a.parts)+[len(a.points)]
  for k,l in zip(cuts,cuts[1:]):
   if l-k<2:continue
   s=LineString(a.points[k:l])
   if file in ['39','21','18']:
    if r.record[-1]!='S1200':continue
    s=s.intersection(box(-85.9,38,-82.6,40.4))
    if s.is_empty:continue
   for g in getattr(s,'geoms',[s]):
    if g.length<.004:continue
    p=list(g.simplify(.0017 if file!='state' else .002).coords)
    for i in range(0,len(p)-1,40):
     ps=p[i:i+41];x,y=ps[0]
     key=str(math.floor(x/5))+'_'+str(math.floor(y/5))
     out[key].append([1 if file=='usa' else 2 if file=='state' else 0,round(min(z[0]for z in ps),3),round(min(z[1]for z in ps),3),round(max(z[0]for z in ps),3),round(max(z[1]for z in ps),3),[round(q,4)for pt in ps for q in pt]])
import os
path=os.path.join(os.path.dirname(__file__),"..","public","roads");os.makedirs(path,exist_ok=True)
for k,v in out.items():json.dump(v,open(os.path.join(path,k)+'.json','w'),separators=(',',':'))
json.dump(list(out),open(os.path.join(path,"index.json"),'w'))
