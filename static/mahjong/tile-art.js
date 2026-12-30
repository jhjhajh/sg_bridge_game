// Original vector carvings. All marks use paths or Latin labels so tile faces
// remain readable on devices without Chinese or Mahjong fonts.
const ink = '#122e50', red = '#c62239', green = '#087050', gold = '#da9632';
const path = (d, fill = ink) => `<path fill="${fill}" d="${d}"/>`;
const line = (d, color = ink, width = 5) =>
  `<path fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" d="${d}"/>`;
const disc = (x,y,r,color) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${color}"/>`;
const repeat = (count, draw) => Array.from({length: count}, (_,i) => draw(i)).join('');
const orbit = (count, motif) => repeat(count, i => `<g transform="rotate(${360*i/count})">${motif}</g>`);
const suitNames = ['Characters', 'Bamboo', 'Circles'];
const honors = ['East wind','South wind','West wind','North wind','Red dragon','Green dragon','White dragon'];
const bonuses = ['Plum','Orchid','Chrysanthemum','Bamboo','Spring','Summer','Autumn','Winter',
  'Cat','Mouse','Rooster','Centipede'];

export function tileName(k) {
  if (!Number.isInteger(k) || k < 0) return 'Face down';
  if (k < 27) return `${k % 9 + 1} ${suitNames[Math.floor(k/9)]}`;
  if (k < 34) return honors[k-27];
  return bonuses[k-34] + (k < 42 ? ` · ${k < 38 ? 'flower' : 'season'} ${(k-34)%4 + 1}` : '');
}

// Four good-luck animals double as the players' portraits.
const eyes = (x,y) => [-1,1].map(sign => {
  const cx = 50 + x*sign;
  return disc(cx,y,5.2,ink)+disc(cx+1,y-1.5,1.7,'white');
}).join('');

const animals = [
  path('M11 50 10 10Q12 6 36 24Q49 20 64 24Q87 7 90 10L89 50C101 105 -1 105 11 50', '#f6ab4d') +
  path('M16 18 29 27 17 39M84 18 71 27 83 39', '#e76a50') +
  path('M9 51 23 56 10 58M11 63 26 65 14 70M91 51 77 56 90 58M89 63 74 65 86 70M35 23 43 37 42 23 50 40 57 23 57 37 65 23', '#b9542c') +
  path('M14 72Q34 73 49 49Q68 73 86 72C75 95 25 95 14 72','#fff4d4') +
  eyes(18,51)+path('M44 61Q50 59 56 61L50 67Z')+line('M50 65Q46 74 40 69M50 65Q54 74 60 69',ink,2.5),
  [20,80].map(x => disc(x,32,20,'#778eab')+disc(x,32,15,'#ffad9c')).join('') +
  path('M12 61C17 7 83 7 88 61Q82 87 50 92Q18 87 12 61', '#93a9c5') +
  path('M12 60Q24 72 50 55Q76 72 88 60Q82 87 50 92Q18 87 12 60','#fff4d4') +
  eyes(16,51)+disc(50,68,7,ink)+line('M36 70 4 66M64 70 96 66M36 75 8 79M64 75 92 79',ink,2.3),
  path('M36 40C5 27 14 3 36 17C36 0 62 0 63 19C83 8 91 30 66 40',red) +
  path('M14 57C12 15 88 15 86 57L94 70 82 69 85 83 68 76Q50 96 32 76L15 83 18 69 6 70','#fff7dc') +
  disc(50,80,12,red)+eyes(15,49)+path('M32 64 50 53 68 64Q53 82 50 83Q47 82 32 64','#ed9b29')+
  line('M39 65Q50 69 61 65','#ca552d',2.7),
  line('M32 36Q34 14 14 11M68 36Q66 14 86 11M17 43 5 36M20 58 5 58M31 74 17 87M83 43 95 36M80 58 95 58M69 74 83 87',ink,5) +
  disc(14,11,5,gold)+disc(86,11,5,gold)+disc(50,55,36,'#ba3d34')+
  disc(50,48,33,'#f36d47')+path('M28 67Q50 53 72 67Q50 100 28 67','#ffe0a1')+
  eyes(16,47)+line('M44 70Q50 75 56 70',ink,2.7),
];
export function avatar(seat) {
  return `<svg viewBox="0 0 100 100" width="100%" height="100%" aria-hidden="true">${animals[seat]}</svg>`;
}

const numbers = [
  'M11 18 52 16', 'M16 7 47 6M10 28 54 27', 'M15 5 48 4M20 17 44 16M10 30 53 29',
  'M12 5 12 30M12 6 52 4 51 30M27 6Q29 17 20 22M36 6 36 19 45 19M12 30 50 29',
  'M15 5 49 4M30 5 24 29M18 15 42 14 41 29M10 30 54 29',
  'M29 3 35 8M11 14 53 12M25 19 14 30M39 19 50 29',
  'M11 16 52 10M29 4 28 25Q28 33 50 28L52 22',
  'M24 11Q22 23 11 30M32 5 37 6Q44 24 54 28',
  'M27 4Q28 22 12 31M14 13 42 11 40 26Q42 33 54 27L55 23',
];
function character(n) {
  return `<g transform="translate(9 9) scale(.92)">${line(numbers[n-1],ink,5.8)}</g>` +
    line('M12 47 60 45M26 42V50M46 42V50M21 54 52 53V65H21V54M21 60H51M36 54V79M14 85V71L58 69V85H53M25 80 47 78M45 75 49 81',red,4.4);
}

const winds = [
  'M11 29 60 27M19 39 54 37 53 56 19 58 19 39M20 48 53 46M36 20V80M35 57Q23 71 10 75M38 56Q52 70 62 72',
  'M12 28 60 26M36 20V38M14 80V40L59 38 58 79 52 78M26 45 30 50M46 44 42 50M24 55 48 54M24 65 48 64M36 55V76',
  'M11 25 62 23M14 78V40L59 39 58 78M29 25V42Q28 58 20 62M42 25V51Q42 57 52 55M14 74 58 73',
  'M26 25V77M12 46 26 44M10 72 25 62M42 22V68Q43 81 60 74L61 64M43 48 58 34',
  'M13 65V35L58 32V65M13 60 58 58M36 21V79',
  'M15 25H31Q26 38 9 46M12 33 19 38M37 21Q46 37 62 42M48 24 43 29M57 30 51 35M17 48 30 47 28 57 17 58 15 66 30 65 26 79 20 78M37 56 41 47 49 46 50 53 59 52M38 61 55 60Q52 72 35 80M40 66 60 79',
];
function honor(k) {
  if (k < 33) return line(winds[k-27], k === 31 ? red : k === 32 ? green : ink, k === 32 ? 4.4 : 5.6);
  return line('M14 23H58V79H14Z',ink,6) + line('M21 30H51V72H21Z',ink,2) +
    line('M15 39H20M15 62H20M52 39H58M52 62H58M31 24V29M41 73V78','#faf5dc',2);
}

const dots = ['g','gb','brb','brrb','ggrgg','ggrrrr','gggrrrr','bbbbbbbb','gggrrrbbb'];
const placements = [
  [[36,49]], [[36,29],[36,68]], [[22,22],[36,49],[50,76]],
  [[22,29],[50,29],[22,68],[50,68]], [[21,23],[51,23],[36,49],[21,75],[51,75]],
  [[22,24],[50,24],[22,49],[50,49],[22,74],[50,74]],
  [[17,17],[36,27],[55,37],[22,53],[50,53],[22,76],[50,76]],
  [[22,18],[50,18],[22,38],[50,38],[22,58],[50,58],[22,78],[50,78]],
  [18,36,54].flatMap(x => [23,49,75].map(y => [x,y])),
];
const bambooColors = ['g','gg','ggg','gggg','ggrgg','gggggg','rgggggg','gggggggg','gbggbggbg'];
function suit(k) {
  const n = k % 9;
  if (k === 9) return line('M16 76Q36 69 57 73M30 55V71M44 54 45 71',ink,4) +
    path('M8 39 21 32Q21 16 36 17Q50 17 51 37Q51 44 65 68Q45 67 30 59Q14 49 21 37',green) +
    path('M13 37 24 31 24 39',red)+disc(30,27,4,'#fff9e7')+disc(30,27,2.5,ink)+
    path('M23 38Q32 46 49 40L58 62Q34 62 23 38',red)+line('M33 46 46 54M41 46 50 53','#fff9e7',2);
  if (k === 18) return `<g transform="translate(36 49)">${disc(0,0,29,green)}${orbit(12,line('M0 14Q-10 25 0 25T0 14','#fdf5da',1.8))}${disc(0,0,14,'#fff7e3')}${disc(0,0,11,red)}${disc(0,0,5,'#fff7e3')}${disc(0,0,3,ink)}</g>`;
  let points = placements[n];
  if (k === 11) points = [[36,30],[20,67],[52,67]];
  // Two bunches of four, clear of the corner numeral.
  if (k === 16) points = [37,70].flatMap(y => [14.5,28.8,43.2,57.5].map(x => [x,y]));
  if (k === 15) points = [[36,16],[22,37],[50,37],[22,58],[50,58],[22,79],[50,79]];
  return points.map(([x,y],i) => {
    const color = ({g:green,r:red,b:ink})[(k < 18 ? bambooColors : dots)[n][i]];
    const scale = [1,1.55,1.22,1.3,1.12,1.12,.98,.92,.86][n];
    const art = k < 18
      ? line('M0 -7V7M-4 -7H4M-4 0H4M-4 7H4',color,5.5)+line('M-1 -4V-2M-1 3V5','#fffcee',1.4)
      : disc(0,0,9.7,color)+disc(0,0,5.8,'#faf5dc')+disc(0,0,3.5,color);
    const size = k === 16 ? '.76 1.34' : scale;
    return `<g transform="translate(${x} ${y}) scale(${size})">${art}</g>`;
  }).join('');
}

function bonus(k) {
  if (k >= 42) return `<g transform="translate(5 17) scale(.62)">${animals[k-42]}</g>`;
  const col = ['#d53149','#834898','#e69110','#398656','#e5617e','#1688aa','#c64822','#3463a3'][k-34];
  return line('M22 83Q46 66 40 39',green,3.2)+path('M34 71Q10 71 10 52Q28 54 34 71M37 66Q39 52 65 53Q54 68 37 66',green)+
    `<g transform="translate(39 34)">${orbit((k-34)%4+5, path('M0 0Q-13 -24 0 -25Q13 -24 0 0',col)+line('M0 -10V-17','#fff4d1',1.2))}${disc(0,0,8,gold)}${disc(0,0,4,ink)}</g>`;
}
const orchid = orbit(6, line('M0 0Q-14 -14 0 -21Q14 -14 0 0','#bae5ec',1.7));
const back = line('M7 7H65V85H7Z','#bae5ec',1.4)+`<g transform="translate(36 46)">${orchid}</g>`;
const cache = new Map();
export function tile(kind) {
  const k = Number.isInteger(kind) && kind >= 0 && kind < 46 ? kind : -1;
  if (cache.has(k)) return cache.get(k);
  const art = k < 0 ? back : k < 9 ? character(k+1) : k < 27 ? suit(k) : k < 34 ? honor(k) : bonus(k);
  const label = k < 0 ? '' : k < 27 ? k % 9 + 1 : k < 34 ? 'ESWNRGW'[k-27]
    : k < 42 ? (k-34)%4 + 1 : ['C','M','R','Ct'][k-42];
  const color = k < 9 || k === 31 || k >= 34 && k <= 37 ? red : k < 18 || k === 32 || k >= 38 ? green : ink;
  const html = `<span class="mj-tile${k < 0 ? ' mj-back' : ''}" role="img" aria-label="${tileName(k)}" title="${tileName(k)}"><svg viewBox="0 0 72 92" aria-hidden="true">${art}${label
    ? `<text x="3" y="19" fill="${color}" stroke="#fff9e7" stroke-width="3" paint-order="stroke" font-family="Arial,sans-serif" font-weight="900" font-size="21">${label}</text>`
    : ''}</svg></span>`;
  cache.set(k,html);
  return html;
}
