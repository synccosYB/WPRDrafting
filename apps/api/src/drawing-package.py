"""Read only server-generated drawing entities in an isolated release folder."""
import shutil,io,json,zipfile,subprocess,math,hashlib
from pathlib import Path
import ezdxf
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.backends.backend_pdf import PdfPages
from matplotlib.collections import LineCollection

data=json.loads(Path("input.json").read_text())
limit=data["tolerance"]
pdf_only=data["pdfOnly"]
status="PRELIMINARY / NOT FOR CONSTRUCTION"
manifest={"status":status,"units":"mm","sheets":[],"holds":data["holds"]}
files={}
def add(name,body):
    if name in files: raise ValueError("Duplicate package entry")
    files[name]=body

def geometry(doc):
    lines=[];texts=[]
    for e in doc.modelspace():
        if e.dxftype()=="LINE":
            lines.append((e.dxf.layer,tuple(e.dxf.start),tuple(e.dxf.end)))
        elif e.dxftype()=="TEXT":
            texts.append((e.dxf.layer,e.dxf.text,tuple(e.dxf.insert),float(e.dxf.height)))
        else: raise ValueError("Unexpected drawing entity")
    return lines,texts

def convert(source,doc,original):
    # Upgrade minimal ASCII DXF to a complete exchange document for the writer.
    doc.dxfversion="AC1015"
    doc.units=4
    # LibreDWG reserves 1F for model space. Relocate any colliding drawing primitive.
    for entity in doc.modelspace():
        if entity.dxf.handle.upper()=="1F":
            if not doc.entitydb.reset_handle(entity,doc.entitydb.next_handle()):
                raise ValueError("Cannot reserve model space handle")
    for entity in doc.modelspace():
        if entity.dxf.layer not in doc.layers: doc.layers.add(entity.dxf.layer)
    doc.saveas("exchange.dxf")
    for name in ["result.dwg","objects.json"]: Path(name).unlink(missing_ok=True)
    writer=["dxf2dwg","-o","result.dwg","exchange.dxf"] if shutil.which("dxf2dwg") else ["dwgwrite","-I","DXF","-o","result.dwg","exchange.dxf"]
    subprocess.run(writer,check=True,timeout=25,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    binary=Path("result.dwg").read_bytes()
    if not binary.startswith(b"AC10"): raise ValueError("Invalid signature")
    subprocess.run(["dwgread","-O","JSON","-o","objects.json","result.dwg"],check=True,
                   timeout=25,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    decoded=json.loads(Path("objects.json").read_text())
    objects=decoded["OBJECTS"]
    handles=[item["handle"][-1] for item in objects]
    if not handles or not all(handles) or len(handles)!=len(set(handles)):
        raise ValueError("Invalid or duplicate DWG handle")
    if decoded["HEADER"]["INSUNITS"]!=4: raise ValueError("Unexpected units")
    layers={x["handle"][-1]:x["name"] for x in objects if x.get("object")=="LAYER"}
    current=([],[])
    for x in objects:
        kind=x.get("entity")
        if kind in (None,"BLOCK","ENDBLK"): continue
        layer=layers[x["layer"][-1]]
        if kind=="LINE":
            current[0].append((layer,tuple(x["start"]),tuple(x["end"])))
        elif kind=="TEXT":
            current[1].append((layer,x["text_value"],(*x["ins_pt"],x.get("elevation",0)),float(x["height"])))
        else: raise ValueError("Unexpected drawing entity")
    peak=0
    for i in range(2):
        before,after=sorted(original[i]),sorted(current[i])
        if not before or len(before)!=len(after): raise ValueError("Missing entities")
        for a,b in zip(before,after):
            if a[:i+1]!=b[:i+1]: raise ValueError("Layer or label changed")
            for x,y in zip(a[i+1:],b[i+1:]):
                delta=abs(x-y) if isinstance(x,float) else math.dist(x,y)
                if not math.isfinite(delta) or delta>limit: raise ValueError("Geometry changed")
                peak=max(peak,delta)
    return binary,peak

with PdfPages("drawing.pdf",metadata={"Title":"WPR coordinated review","Subject":status}) as pdf:
    def page(title):
        fig=plt.figure(figsize=(16.54,11.69))
        fig.text(.04,.955,title[:130],weight="bold",fontsize=14,color="#123354",parse_math=False)
        fig.text(.04,.025,"WPR DRAFTING     /     "+status+"     /     NTS     /     mm",color="#993126",weight="bold")
        return fig
    def finish(fig):
        pdf.savefig(fig);plt.close(fig)
    for i,s in enumerate(data["sheets"]):
        stem=f"{i+1:03}-{s['trade']}"
        raw=s["dxf"].encode()
        doc=ezdxf.read(io.StringIO(s["dxf"]))
        lines,texts=geometry(doc)
        if not lines: raise ValueError("Empty drawing")
        record={k:v for k,v in s.items() if k not in ("dxf","svg","dimensions","devices")}
        record.update(file=stem,page=i+1,dxfHash=hashlib.sha256(raw).hexdigest())
        manifest["sheets"].append(record)
        fig=page(s["id"]+"   /   R"+str(s["revision"]))
        ax=fig.add_axes([.035,.065,.93,.85]);ax.axis("off");ax.set_aspect("equal")
        def color(layer):
            if layer.startswith("A-"): return "#a4aeb7"
            if any(t in layer for t in ["HOLD","CONFLICT","CHECK"]): return "#ad2626"
            if "CONCEPT" in layer:return "#9c4900"
            return "#155580"
        ax.add_collection(LineCollection([(a[:2],b[:2]) for layer,a,b in lines],colors=[color(l) for l,a,b in lines],linewidths=.45))
        ax.autoscale_view();ax.margins(.045)
        span=max(ax.get_xlim()[1]-ax.get_xlim()[0],ax.get_ylim()[1]-ax.get_ylim()[0])
        for layer,text,p,h in texts:
            if layer.endswith(("-DIM-INDEX","-SHEET")) or layer=="QA":continue
            ax.text(*p[:2],text,color=color(layer),fontsize=max(4,min(10,h*760/span)),parse_math=False)
        fig.text(.04,.918,s["source"][:140]+("" if s.get("warning") else "   /   Max deviation %.4f mm"%s["error"]),parse_math=False)
        if s.get("warning"): fig.text(.04,.899,"WARNING: "+s["warning"],color="#b3261e",weight="bold",parse_math=False)
        finish(fig)
        if pdf_only:continue
        add("DXF/"+stem+".dxf",raw)
        add("SVG/"+stem+".svg",s["svg"].encode())
        add("Schedules/"+stem+".json",json.dumps({"dimensions":s["dimensions"],"equipment":s["devices"]},ensure_ascii=False).encode())
        try:
            binary,peak=convert(raw,doc,(lines,texts))
            add("DWG/"+stem+".dwg",binary)
            record["dwg"]="round-trip checked";record["roundTripMm"]=peak
        except Exception as exc:
            record["dwg"]="Withheld: "+type(exc).__name__
    rows=[str(i+1)+"   "+s["id"]+"   /   "+s.get("dwg","") for i,s in enumerate(manifest["sheets"])]+data["holds"]
    import textwrap
    rows=[line for r in rows for line in textwrap.wrap(r,width=130)]
    for start in range(0,len(rows),38):
        fig=page("Drawing register and outstanding review items")
        for j,line in enumerate(rows[start:start+38]):fig.text(.04,.9-j*.022,line,fontsize=10,parse_math=False)
        finish(fig)
if not pdf_only:
    add("Coordinated.pdf",Path("drawing.pdf").read_bytes())
    add("manifest.json",json.dumps(manifest,indent=2).encode())
    for name,body in data["csv"].items():add(name,body.encode())
    with zipfile.ZipFile("drawing.zip","w",zipfile.ZIP_DEFLATED) as bundle:
        for path,content in files.items():bundle.writestr(path,content)
    Path("count").write_text(str(sum(k.startswith("DWG/") for k in files)))
