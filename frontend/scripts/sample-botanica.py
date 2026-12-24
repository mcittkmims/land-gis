"""Sample Mapzen Terrarium elevation values in the Botanica street coordinate frame.
Inputs: https://s3.amazonaws.com/elevation-tiles-prod/terrarium/13/{x}/{y}.png
saved as {x}-{y}.png, x in 4752..4753, y in 2881..2882. Requires Pillow.
"""
from PIL import Image
import math,json
grids={(x,y):Image.open(f'{x}-{y}.png') for x in (4752,4753) for y in (2881,2882)}
def alt(u,v):
    east=.68*(u-1)-.733*v
    north=.733*(u-1)+.68*v
    lon=28.87102+east/76095
    lat=46.97673+north/111180
    x=int((lon/360+.5)*8192*256)
    y=int((1-math.asinh(math.tan(math.radians(lat)))/math.pi)*4096*256)
    r,g,b=grids[x//256,y//256].getpixel((x%256,y%256))[:3]
    return r*256+g+b/256-32768

def mean(u,v):
    # Average out isolated roofs and tree cover before interpolating.
    return round(sum(alt(u+i*15,v+j*15) for i in range(-3,4) for j in range(-3,4))/49)
print(json.dumps([[mean(x,z) for x in range(-1600,1601,40)] for z in range(-1000,2001,40)],separators=(',',':')))
