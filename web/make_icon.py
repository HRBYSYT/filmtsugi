import sys
from PIL import Image, ImageDraw
out=sys.argv[1]
for s in (180,512):
    k=s/180
    im=Image.new('RGB',(s,s),'#14110f'); d=ImageDraw.Draw(im)
    d.rectangle([0,int(30*k),s,int(150*k)],fill='#0b0908')
    for i,c in enumerate(['#c9873f','#d9cbb4']):
        y=int((38+i*58)*k)
        d.rounded_rectangle([int(52*k),y,int(166*k),y+int(48*k)],radius=int(8*k),fill=c)
    for i in range(2):
        y=int((50+i*58)*k)
        d.rounded_rectangle([int(16*k),y,int(36*k),y+int(24*k)],radius=int(5*k),fill='#14110f',outline='#e8862e',width=max(1,int(2*k)))
    d.line([int(48*k),int(91*k),int(170*k),int(91*k)],fill='#e8862e',width=max(2,int(3*k)))
    im.save(f'{out}/icon-{s}.png')
