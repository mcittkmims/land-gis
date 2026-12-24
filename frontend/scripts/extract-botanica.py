"""Generate the local Dacia streets and footprints from OpenStreetMap map.json responses.
Source boxes (min lon, min lat, max lon, max lat):
28.8610,46.9720,28.879,46.983, 28.847,46.966,28.867,46.9755 and 28.846,46.974,28.8715,46.992
Output coordinates in metres along and across Bd. Dacia, centered on Portile Orasului.
© OpenStreetMap contributors, https://www.openstreetmap.org/copyright (ODbL).
"""
import json,math,sys,re
from collections import Counter
elements={}
for source in sys.argv[1:]:
    for e in json.load(open(source))["elements"]:
        elements[e["type"],e["id"]]=e
def local(lon,lat):
    east=(lon-28.87102)*76095
    north=(lat-46.97673)*111180
    return (round(.68*east+.733*north+1),round(-.733*east+.68*north))
nodes={id:local(e["lon"],e["lat"]) for (kind,id),e in elements.items() if kind=="node"}
def outer(members):
    parts=[elements["way",m["ref"]]["nodes"] for m in members if m["role"]=="outer" and ("way",m["ref"]) in elements]
    if not parts:return []
    result=parts.pop()
    while parts and result[-1]!=result[0]:
        for i,part in enumerate(parts):
            if part[0]==result[-1] or part[-1]==result[-1]:
                result=result+(part if part[0]==result[-1] else part[::-1])[1:]
                parts.pop(i)
                break
        else:return []
    return result
def simplify(q,tol):
    if len(q)<3:return q
    x,y=q[0]
    a,b=q[-1][0]-x,q[-1][1]-y
    def error(p):
        t=max(0,min(1,((p[0]-x)*a+(p[1]-y)*b)/max(1,a*a+b*b)))
        return math.hypot(p[0]-x-t*a,p[1]-y-t*b)
    dist,i=max((error(q[k]),k) for k in range(1,len(q)-1))
    if dist<tol:return [q[0],q[-1]]
    return simplify(q[:i+1],tol)[:-1]+simplify(q[i:],tol)
# Pin shared nodes before simplification. Otherwise opposing curbs and
# feeder roads can miss the center of a curved street by several metres.
links=Counter(ref for (kind,_),way in elements.items() if kind=='way'
              and 'highway' in way.get('tags',{}) for ref in way['nodes'])
def street(refs,q):
    anchors=[0]+[i for i in range(1,len(q)-1) if links[refs[i]]>1]+[len(q)-1]
    result=[q[0]]
    for start,end in zip(anchors,anchors[1:]):
        result+=simplify(q[start:end+1],.67)[1:]
    return result

roads=[]
loop={}
buildings=[]
for key,e in elements.items():
    t=e.get("tags",{})
    if not ("building" in t or "highway" in t):continue
    refs=outer(e["members"]) if key[0]=="relation" and "building" in t else e.get("nodes",[])
    if not refs or not all(id in nodes for id in refs):continue
    q=[nodes[id] for id in refs]
    x,y=[sum(c)/len(c) for c in zip(*q)]
    # Retain both halves of the one-way Grădina Botanică turning loop.
    # Its stops and bends are anchors for the platforms and trolley wires.
    if key in (("way",460741187),("way",95389867)):
        loop[key[1]]=q
        continue
    # A long arterial can cross the edge of the model even if its
    # centroid falls outside. Keep its full alignment up to the next node.
    if abs(x)>1350 or y>=1650:continue
    if y<=-375 and not (t.get("highway")=="primary" and max(b for a,b in q)>-375):continue
    if "building" in t and q[0]==q[-1]:
        dispatch=key==("way",32450167)
        if y < -295 and not dispatch:continue
        if t["building"] in ("garage","garages","roof","shed","kiosk","hut"):continue
        area=abs(sum(a*d-b*c for (a,b),(c,d) in zip(q,q[1:])))/2
        central=abs(x)<350 and y<350
        if area<(135 if central else 330):continue
        if t.get("addr:street")=="Bulevardul Dacia" and t.get("addr:housenumber") in ("50","51","51/1"):continue
        polygon=simplify(q,1.15 if central else 2.5)[:-1]
        if len(polygon)<3:continue
        residential=t["building"] in ("apartments","residential","dormitory")
        default=9 if residential else 2 if area<550 or t["building"] in ("commercial","retail") else 4
        n=re.match(r"\d+",t.get("building:levels",""))
        level=int(n.group()) if n else (2 if dispatch else default)
        buildings.append([level,*[v for p in polygon for v in p]])
    elif "highway" in t:
        h=t["highway"]
        width={"primary":11,"secondary":9,"tertiary":8,"residential":6,"service":4,"primary_link":6,"unclassified":5,"secondary_link":5,"tertiary_link":5}.get(h)
        if not width or (width==4 and (y>430 or abs(x)>395)):continue
        if h=="primary" and "Dacia" in t.get("name",""):continue
        # Keep service streets on the city side of Grădina Botanică.
        # The trolleybus loop on the approach side is handled above.
        if h not in ("primary","primary_link") and min(b for a,b in q)<-243:
            if h!="service" or any(b < -252-.37*a-8 for a,b in q):continue
        roads.append([width,*[v for p in street(refs,q) for v in p]])
terminal=loop[460741187]+loop[95389867][1:]
print(json.dumps(dict(terminal=terminal,source="© OpenStreetMap contributors · ODbL 1.0 · https://www.openstreetmap.org/copyright",buildings=buildings,roads=roads),separators=(',',':'),ensure_ascii=False))
