// The three buttons in atlas.css align with these original chart coordinates.
const layers = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 940 650" preserveAspectRatio="none">',
  '<defs>',
  '<radialGradient id="ocean" cx=".47" cy=".45" r=".74"><stop stop-color="#154759"/><stop offset=".65" stop-color="#0b3042"/><stop offset="1" stop-color="#092334"/></radialGradient>',
  '<radialGradient id="shelf"><stop stop-color="#54bfae" stop-opacity=".4"/><stop offset=".53" stop-color="#258b8b" stop-opacity=".19"/><stop offset="1" stop-color="#1e868b" stop-opacity="0"/></radialGradient>',
  '<linearGradient id="rock" x2=".42" y2="1"><stop stop-color="#42877b"/><stop offset=".64" stop-color="#245e5b"/><stop offset="1" stop-color="#174749"/></linearGradient>',
  '<linearGradient id="ray"><stop stop-color="#ffe6aa" stop-opacity=".44"/><stop offset="1" stop-color="#ffe6aa" stop-opacity="0"/></linearGradient>',
  '<radialGradient id="lamp"><stop stop-color="#ffd790" stop-opacity=".95"/><stop offset="1" stop-color="#ffd470" stop-opacity="0"/></radialGradient>',
  '<pattern id="grid" width="94" height="81.25" patternUnits="userSpaceOnUse"><path fill="none" stroke="#a8dedc" stroke-opacity=".12" d="M0 81.25V0H94"/><circle r="2.1" fill="#8abcbd" opacity=".36"/></pattern>',
  '<pattern id="hatch" width="6" height="5" patternUnits="userSpaceOnUse"><path d="M-1 4 4 -1 M2 6 7 1" stroke="#1c3735" opacity=".42" fill="none"/></pattern>',
  '</defs><path fill="url(#ocean)" d="M0 0H940V650H0z"/><path fill="url(#grid)" d="M0 0H940V650H0z"/>',
];
let seed = 541;
function random() { seed = seed * 16807 % 2147483647; return seed/2147483647; }
const n = v => Math.round(v*10)/10;
function loop(x,y,w,h,twist,k,count=66) {
  const vertices = [];
  for (let i=0; i<count; i++) {
    const a = i * Math.PI * 2 / count;
    const r = 1 + .16*Math.cos(3*a+k) + .083*Math.sin(4*a+k/2) + .076*Math.sin(7*a+k) + .041*Math.cos(11*a+k) + .027*Math.sin(19*a-k);
    const u = w*r*Math.cos(a), v = h*r*Math.sin(a);
    vertices.push(n(x+u*Math.cos(twist)-v*Math.sin(twist)) + ' ' + n(y+v*Math.cos(twist)+u*Math.sin(twist)));
  }
  return 'M' + vertices.join(' ') + 'Z';
}
function shore(x,y,w,h,tilt,k,detail=true) {
  const outline = j => loop(x,y,w*j,h*j,tilt,k,detail ? 76 : 27);
  layers.push(`<ellipse cx="${x}" cy="${y}" rx="${w*2.7}" ry="${h*3.5}" fill="url(#shelf)"/>`);
  for (const scale of detail ? [2.6,2.12,1.8,1.55,1.42,1.25,1.12] : [1.6,1.24]) {
    layers.push(`<path d="${outline(scale)}" fill="none" stroke="#81d2c6" opacity="${n(.44/scale**2)}" stroke-width="1"/>`);
  }
  layers.push(`<path d="${outline(1)}" fill="#092d34" transform="translate(0 6)"/><path d="${outline(1)}" fill="url(#rock)" stroke="#9ecdb0" stroke-width="1.7"/>`);
  if (!detail) return;
  layers.push(`<path d="${outline(.94)}" fill="url(#hatch)"/>`);
  for(const z of [.86,.73,.63,.52,.38,.27,.14]) {
    layers.push(`<path d="${outline(z)}" fill="#a6cf9d" fill-opacity=".066" stroke="#c8ddb5" stroke-opacity=".48" stroke-width="1.2"/>`);
  }
  for(let i=0;i<31;i++) {
    const a = random()*6.28, d = .2+random()*.51, u = w*d*Math.cos(a), v=h*d*Math.sin(a);
    const xx = n(x+u*Math.cos(tilt)-v*Math.sin(tilt)), yy=n(y+v*Math.cos(tilt)+u*Math.sin(tilt));
    const height = n(6+random()*15);
    layers.push(`<path d="M${xx} ${yy}l4 -${height} 4 ${height}z" fill="#163e3e" opacity=".9"/><path d="M${xx} ${yy}l4 -${height} 0 ${height}z" fill="#77a585"/>`);
  }
}
for (let i=0;i<166;i++) {
  const x=n(random()*940), y=n(random()*650);
  layers.push(`<path d="M${x} ${y}q4 -3 9 0t9 0" fill="none" stroke="#a8dedc" opacity="${n(.1+random()*.21)}"/>`);
}
layers.push('<path d="M-20 358Q260 675 526 471T720 380Q681 65 376 195T202 430" stroke="#ffdaa1" stroke-width="1.45" stroke-dasharray="4 9" stroke-linecap="round" opacity=".65" fill="none"/>');
shore(376,201,100,55,-.27,1.2);
shore(252,171,22,13,.32,4,false);
shore(472,118,16,7,-.58,5,false);
shore(196,443,93,47,.18,4.5);
shore(304,480,23,10,-.33,2,false);
shore(125,373,18,13,.28,7,false);
shore(716,382,103,56,-.58,1);
shore(793,441,32,11,-.65,2,false);
shore(624,337,14,8,.17,0,false);
layers.push(
  '<path d="M373 126 651 12 651 91 373 133z" fill="url(#ray)"/>',
  '<g transform="translate(373 130)"><path d="M-7 11h14l6 47h-26z" fill="#e3dfbd"/><path d="M0 11h7l6 47H0z" fill="#9eab97"/><path d="M-11 42h22l-1-11h-20Z M-8 20H8l-1-8H-7Z" fill="#ca724c"/><path d="M-11 7h22v6h-22zM-11-6 0-16 11-6Z" fill="#143f41" stroke="#d7b376" stroke-width="1"/><path d="M-7-5H7V7H-7z" fill="#ffdb84"/><circle r="33" fill="url(#lamp)"/><circle r="5" fill="#fff5cc"/></g>',
  '<path d="M526 368v-27l-19 27z" fill="#f5e0b8"/><path d="M529 368v-19l10 19z" fill="#d69466"/><path d="M504 371h39l-6 6h-26z" fill="#ffe8b5"/>',
  '<path d="M105 263q9 -4 17 4 4-10 14-10m9-15q8-2 13 5 5-7 13-8m655 309q7-1 12 6 4-9 12-10" fill="none" stroke="#b3cece" opacity=".8" stroke-width="2"/>',
  '</svg>',
);
export default layers.join('\n');
