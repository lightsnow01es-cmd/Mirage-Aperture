/* First Light · A monochrome optical alignment for the ANS / DSAI mark.
   A single frame function drives the desktop and the offline 60p master. */
(function(global) {
  "use strict";
  const TAU=Math.PI*2, RAD=Math.PI/180, {cos,sin,exp,pow}=Math;
  const clamp=x=>Math.max(0,Math.min(1,x));
  function ease(a,b,t){const q=clamp((t-a)/(b-a));return q*q*(3-2*q)}
  const time=6.4;
  function draw(canvas,seconds,options={}) {
    const ctx=canvas.getContext("2d"),w=canvas.width,h=canvas.height;
    const unit=Math.min(w/1340,h/1080),t=seconds;
    const S=(a,b)=>ease(a,b,t),bell=(at,d)=>exp(-(((t-at)/d)**2));
    const mix=(a,b,x)=>a+(b-a)*x;
    const color=(a=1)=>"rgba(234,241,248,"+clamp(a)+")";
    function line(x,y,X,Y,th,alpha){
      ctx.lineWidth=th;ctx.strokeStyle=color(alpha);ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(X,Y);ctx.stroke();
    }
    function arc(x,y,r,a,b,th,alpha){
      if(b<=a||alpha<.002)return;
      ctx.lineWidth=th;ctx.strokeStyle=color(alpha);ctx.beginPath();ctx.arc(x,y,r,a,b);ctx.stroke();
    }
    function text(str,x,y,size,space,alpha,font,weight=400) {
      if(alpha<.002)return;
      ctx.font=weight+" "+size+"px "+font;
      ctx.textAlign="center";ctx.textBaseline="middle";ctx.fillStyle=color(alpha);
      const letters=Array.from(str);
      const widths=letters.map(c=>ctx.measureText(c).width);
      let at=x-(widths.reduce((a,b)=>a+b,0)+space*(letters.length-1))*.5;
      letters.forEach((c,i)=>{ctx.fillText(c,at+widths[i]/2,y);at+=widths[i]+space});
    }
    function halo(x,y,r,a,wide=1) {
      if(a<.002)return;
      ctx.save();ctx.translate(x,y);ctx.scale(wide,1);
      const light=ctx.createRadialGradient(0,0,0,0,0,r);
      light.addColorStop(0,color(a));light.addColorStop(.12,color(a*.56));
      light.addColorStop(.38,color(a*.15));light.addColorStop(1,color(0));
      ctx.fillStyle=light;ctx.fillRect(-r,-r,2*r,2*r);ctx.restore();
    }
    function dot(x,y,r,a){
      ctx.beginPath();ctx.arc(x,y,r,0,TAU);ctx.fillStyle=color(a);ctx.fill();
    }
    function axis(x,y,length,width,alpha) {
      ctx.save();ctx.translate(x,y);
      const g=ctx.createLinearGradient(-length,0,length,0);
      for(const [s,a] of [[0,0],[.34,.23],[.5,1],[.66,.23],[1,0]])g.addColorStop(s,color(alpha*a));
      ctx.fillStyle=g;ctx.fillRect(-length,-width/2,length*2,width);ctx.restore();
    }
    ctx.resetTransform();ctx.globalAlpha=1;ctx.clearRect(0,0,w,h);
    const app=!!options.desktop;
    const fade=1-S(5.28,6.18);
    const resolve=S(1.55,3.78),reveal=S(.04,.64);
    const dial=1-S(2.76,4.0);
    const base=app?1-S(5.22,6.3):1;
    ctx.fillStyle="rgba(3,4,6,"+base+")";ctx.fillRect(0,0,w,h);
    ctx.save();ctx.translate(w*.5,h*.5);ctx.scale(unit,unit);
    ctx.globalAlpha=reveal*fade;
    const pull=S(.36,3.35),square=S(.1,2.88);
    const zoom=1.03+4.2*pow(1-pull,2.1)+.32*(1-S(1.,4.8));
    const cy=mix(0,-127,S(2.38,3.99));
    const tilt=.81*(1-square),roll=RAD*(-31*(1-square)+3*(1-S(1.45,3.25)));
    const focus=1-S(.25,2.66);
    const orbitDir=-21*RAD;
    // Orthographic camera over stacked diaphragm plates. Move the focal point
    // from the engraved five-notches sector to the axis of the instrument.
    halo(-230*(1-pull),cy,500,.092+.08*(1-pull),1.55);
    ctx.save();ctx.translate(0,cy);ctx.scale(zoom,zoom);ctx.rotate(roll);ctx.scale(1,cos(tilt));
    ctx.translate(-84*focus,113*focus);
    if(dial>.001){
      ctx.save();
      const ring=(r,a,th=1)=>arc(0,0,r,0,TAU,th,a*dial);
      const metal=ctx.createLinearGradient(-220,-202,120,205);
      for(const [k,c] of [[0,.018],[.2,.084],[.41,.016],[.72,.048],[1,.006]])metal.addColorStop(k,color(c*dial));
      ctx.beginPath();ctx.arc(0,0,275,0,TAU);ctx.arc(0,0,171,0,TAU,true);ctx.fillStyle=metal;ctx.fill("evenodd");
      for (const [r,a,th] of [[274,.15,.5],[269,.15,.55],[254,.43,.52],[219,.21,.55],[217,.10,1.8],[196,.23,.4],[174,.18,.6],[170,.28,.55],[143,.15,.5],[123,.24,.4],[115,.12,.54]])ring(r,a,th);
      ctx.rotate((24*(1-S(.25,2.4))+3*(1-S(1.4,2.6)))*RAD);
      for(let i=0;i<240;i++){
        const major=i%20===0,middle=i%5===0;
        const size=major?16:middle?10:4.7,th=major?1.04:middle?.72:.48;
        ctx.rotate(TAU/240);
        line(0,-253,0,-253+size,th,dial*(major?.98:middle?.66:.32));
        if(major)text(String((i/20*30+3)%360).padStart(3,"0"),0,-227,7.2,1.3,dial*.66,'"JetBrains Mono",Consolas,monospace');
      }
      ctx.restore();
      // Alternating specular faces slide apart, exposing the optical axis.
      const petals=1-S(1.56,2.98),pupil=9+111*S(.54,2.85);
      if(petals>.001){
        ctx.save();
        ctx.beginPath();ctx.arc(0,0,124,0,TAU);ctx.clip();
        ctx.rotate(-.60+.86*S(.32,2.74));
        for(let i=0;i<12;i++) {
          const a=TAU/12,xx=pupil*Math.tan(a/2);
          ctx.rotate(a);
          ctx.beginPath();ctx.moveTo(pupil,-xx);ctx.lineTo(pupil,xx);
          ctx.quadraticCurveTo(pupil+50,93,174,120);
          ctx.lineTo(185,-107);ctx.quadraticCurveTo(122,18,pupil,-xx);
          const g=ctx.createLinearGradient(pupil,-xx,143,64);
          const l=(.115+.06*cos(i*.9+2*t))*petals;
          g.addColorStop(0,color(l));g.addColorStop(.4,color(.02*petals));g.addColorStop(1,color(l*.43));
          ctx.fillStyle=g;ctx.fill();ctx.strokeStyle=color(.13*petals);ctx.lineWidth=.35;ctx.stroke();
        }
        ctx.restore();
      }
      // Sighting guides slide to the origin as the aperture locks.
      for(let j=0;j<4;j++){
        ctx.save();ctx.rotate(j*TAU/4);
        const z=156+38*(1-resolve);
        line(z,0,520,0,.55,.26*dial);
        line(302,-5,302,5,.65,.52*dial);line(296,0,308,0,.65,.52*dial);
        ctx.restore();
      }
      ctx.save();ctx.rotate(-.35*(1-pull));
      for(let i=0;i<120;i++) {
        ctx.rotate(TAU/120);
        const thick=i%10===0;
        line(0,-196,0,thick?-184:-192,thick?.8:.4,dial*(thick?.72:.24));
      }
      ctx.restore();
    }
    const light=.17+.83*S(1.2,2.74),angle=TAU*.30;
    // The institute ring is intentionally open along the lower meridian.
    const sweep=S(.22,2.65);
    const a0=angle, a1=angle+.90*TAU;
    arc(0,0,128,a0,a1,1.18,.22*dial);
    arc(0,0,128,a0,mix(a0,a1,sweep),1.82,.96);
    const glint=mix(a0,a1,sweep);
    halo(cos(glint)*128,sin(glint)*128,14,.68*(1-S(2.30,2.72)));
    ctx.save();ctx.translate(-256,-256);
    const crescent=new Path2D("M 150.63 326.9 A 128.4 128.4 0 1 1 378.04 220.85 A 127 127 0 1 0 150.63 326.9 Z");
    ctx.fillStyle=color(.29+.71*S(.75,1.82));ctx.fill(crescent);ctx.restore();
    arc(0,0,148,-84*RAD,-30*RAD,1.5,.54+.45*light);
    for(let i=0;i<5;i++){
      const a=(-80+i*11.55)*RAD,lit=S(.16+i*.16,.37+i*.16);
      const len=140-4*bell(.35+i*.16,.12);
      line(len*cos(a),len*sin(a),157*cos(a),157*sin(a),2.2,.19+.81*lit);
      halo(148*cos(a),148*sin(a),9,.7*bell(.35+i*.16,.12));
    }
    // One orbital sweep, with the far segment masked by the ring.
    const orbit=S(1.16,3.23);
    const end=Math.acos(109.51*cos(orbitDir)/197);
    const head=end-TAU*(1-orbit);
    ctx.save();ctx.rotate(orbitDir);
    for(const [start,stop,width,opacity] of [[-TAU+end,-2.38,2.6,1],[-2.09,-1.048,1.48,.78],[-.79,end,2.6,1]]){
      const b=Math.min(head,stop);
      if(b<=start)continue;
      ctx.beginPath();ctx.ellipse(0,0,197,46.3,0,start,b);
      ctx.lineWidth=width;ctx.strokeStyle=color(opacity);ctx.stroke();
    }
    const node=6.95*S(1.12,1.6)+2.15*bell(3.25,.15);
    const nx=197*cos(head),ny=46.3*sin(head);
    halo(nx,ny,39,node*.074*(1-S(3.22,3.85)));
    dot(nx,ny,node,1);ctx.restore();
    const burst=bell(2.86,.18)+.24*bell(.72,.34);
    halo(0,0,92,.068+burst*.51);
    halo(0,0,13,burst*.49,20);
    axis(0,0,420,.5,.25*dial);
    ctx.save();ctx.rotate(Math.PI/2);axis(0,0,349,.5,.25*dial);ctx.restore();
    const core=S(1.38,2.95);
    if(core>0){
      ctx.save();ctx.scale(core,core);
      ctx.translate(-256,-256);
      ctx.fillStyle=color(.98);
      ctx.fill(new Path2D("M256 74 L258.1 236 Q259 253 276 253.9 L438 256 L276 258.1 Q259 259 258.1 276 L256 438 L253.9 276 Q253 259 236 258.1 L74 256 L236 253.9 Q253 253 253.9 236 Z"));
      ctx.restore();
    }
    ctx.restore();
    // A single white measuring line, no simulated application telemetry.
    const spread=S(3.06,3.95),ink=S(3.02,3.72);
    const chinese='"Noto Serif SC","STSong",SimSun,serif',sans='"Inter","Segoe UI",sans-serif';
    text('自然科学院 · 深空架构研究所',0,143+9*(1-ink),38,8.2+5*(1-ink),ink,chinese,400);
    const en=S(3.36,4.02);
    text('ANS · DSAI',0,218,20,8,en,sans,400);
    for(const k of [-1,1])line(k*128,218,k*(128+179*spread),218,.92,.72*spread);
    text('MIRAGE    /    APERTURE',0,373,15,4.5,S(3.79,4.47)*.68,sans,450);
    ctx.restore();
    if(app && t>5.08 && options.landing) {
      const d=S(5.08,6.38),dest=options.landing;
      const x=mix(w/2,dest.x,d),y=mix(h/2+cy*unit,dest.y,d)-Math.sin(Math.PI*d)*67*unit;
      ctx.save();ctx.translate(x,y);ctx.scale(unit,unit);ctx.globalAlpha=S(5.08,5.22)*(1-S(6.1,6.38));
      halo(0,0,29,.49);axis(0,0,48,1.4,.9);
      ctx.rotate(TAU/4);axis(0,0,44,1.4,.9);dot(0,0,2.2,1);ctx.restore();
    }
  }
  global.MirageFirstLight={draw,time};
})(window);
