const fs = require('node:fs');
const path = require('node:path');

const [routesFile, stopsFile, snapshotDate] = process.argv.slice(2);
if (!routesFile || !stopsFile || !/^\d{4}-\d{2}-\d{2}$/.test(snapshotDate ?? '')) {
  throw new Error('Usage: node tools/build-osm.cjs routes.json stops.json YYYY-MM-DD');
}
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const input = read(routesFile);
const relations = (input.elements ?? Object.values(input)).filter(el => el.type === 'relation' && el.tags?.route === 'bus');
const stopData = read(stopsFile).elements;
const osmStops = new Map(stopData.map(el => [el.type + ':' + el.id, el]));
const stationName = tags => (tags?.['name:zh-Hans'] ?? tags?.['name:zh'] ?? tags?.name ?? '').trim();
const project = ({lon,lat}) => [Number(((lon-118.3)*94.2).toFixed(3)),Number(((32.6-lat)*111.2).toFixed(3))];
const validPoint = point => Number.isFinite(point?.lon) && Number.isFinite(point?.lat);
const samePoint = (a,b) => a[0]===b[0] && a[1]===b[1];
const sameName = (a,b) => a && b && a.normalize('NFKC').replace(/[·\s]/g,'') === b.normalize('NFKC').replace(/[·\s]/g,'');
const stops = [];
const stopIds = new Map();
const matchRadius = .25;

function routeCode(tags) {
  const name = tags.name?.split(/[:：]/)[0].replace(/^南京公交(?:集团)?/,'').trim();
  if (/^[A-Z]*\d+路.+$/i.test(name ?? '')) return name;
  const ref = tags.ref?.trim() || name;
  return /^[A-Z]*\d+$/i.test(ref ?? '') ? ref.toUpperCase()+'路' : ref;
}

function routePaths(relation, backward) {
  const ways = relation.members.filter(m => m.type === 'way' &&
    (m.role === '' || (backward ? m.role === 'backward' : m.role === 'forward')) &&
    m.geometry?.length >= 2 && m.geometry.every(validPoint));
  const paths = [];
  for (const [i,way] of ways.entries()) {
    const points = way.geometry.map(project);
    const previous = paths.at(-1);
    if (previous && samePoint(previous.at(-1), points.at(-1))) points.reverse();
    if (previous && samePoint(previous.at(-1), points[0])) {
      previous.push(...points.slice(1));
      continue;
    }
    const next = ways[i+1]?.geometry;
    if (next && [next[0],next.at(-1)].some(point => samePoint(project(point),points[0]))) points.reverse();
    paths.push(points);
  }
  return paths;
}

function stopRows(relation, backward) {
  const rows = [];
  for (const member of relation.members) {
    if (!/^(platform|stop)(_|$)/.test(member.role) && member.role !== (backward ? 'backward_stop' : 'forward_stop') && member.role !== '') continue;
    const source = osmStops.get(member.type+':'+member.ref);
    if (member.role === '' && source?.tags?.highway !== 'bus_stop' && !['platform','stop_position'].includes(source?.tags?.public_transport)) continue;
    const rawName = stationName(source?.tags);
    const mixed = rawName.includes(';') && Boolean(source?.tags?.amenity || source?.tags?.shop);
    const name = mixed ? rawName.split(';')[0].trim() : rawName;
    if (!name) continue;
    const location = source?.center ?? source;
    const point = validPoint(location) ? location : validPoint(member) ? member : null;
    if (!point) continue;
    const [x,y] = project(point);
    const key = member.type+':'+member.ref;
    const platform = member.role.startsWith('platform') || source?.tags?.public_transport==='platform';
    const row = {name,x,y,key,role:member.role,platform,mixed};
    const previous = rows.at(-1);
    const duplicateRadius = previous?.mixed || mixed || previous?.platform!==platform ? .15 : .025;
    if (previous && (previous.key===key || (sameName(previous.name,name) && Math.hypot(previous.x-x,previous.y-y)<duplicateRadius))) {
      if ((previous.mixed&&!mixed)||(!mixed&&platform&&!previous.platform)) {
        if (previous.role.endsWith('_only')&&!member.role.endsWith('_only')) row.role=previous.role;
        rows[rows.length-1]=row;
      }
      continue;
    }
    rows.push(row);
  }
  const distinct = rows.filter(row=>!row.mixed || !rows.some(other=>!other.mixed&&sameName(row.name,other.name)&&
    Math.hypot(row.x-other.x,row.y-other.y)<.15));
  const start = distinct.findIndex(row => row.role.endsWith('_entry_only'));
  const end = distinct.findIndex(row => row.role.endsWith('_exit_only'));
  if (start === end + 1 && end >= 0) return [...distinct.slice(start),...distinct.slice(0,start)];
  return distinct;
}

function trackCoversStop({x,y},paths) {
  for (const points of paths) for (let i=1;i<points.length;i++) {
    const [ax,ay]=points[i-1], [bx,by]=points[i], dx=bx-ax, dy=by-ay;
    const length=dx*dx+dy*dy;
    if (!length) continue;
    const t=Math.max(0,Math.min(1,((x-ax)*dx+(y-ay)*dy)/length));
    if ((x-ax-t*dx)**2+(y-ay-t*dy)**2<=matchRadius**2) return true;
  }
  return false;
}

function direction(relation, backward=false) {
  const {from,to} = relation.tags;
  const rows = stopRows(relation,backward);
  if (rows.length<2) return null;
  if (backward) rows.reverse();
  const expectedFirst = backward ? to : from;
  const expectedLast = backward ? from : to;
  if (Number(Boolean(sameName(rows.at(-1).name,expectedFirst)))+Number(Boolean(sameName(rows[0].name,expectedLast))) >
      Number(Boolean(sameName(rows[0].name,expectedFirst)))+Number(Boolean(sameName(rows.at(-1).name,expectedLast)))) rows.reverse();
  const geometry = routePaths(relation,backward);
  const unmatched = geometry.length ? rows.filter(row=>!trackCoversStop(row,geometry)).length : 0;
  const trackIssue = unmatched>=2 && unmatched/rows.length>=.2;
  const partialStops = !sameName(rows[0].name,expectedFirst) || !sameName(rows.at(-1).name,expectedLast);
  return {rows,paths:trackIssue?[]:geometry,f:expectedFirst||rows[0].name,t:expectedLast||rows.at(-1).name,
    osmId:relation.id,partialStops,trackIssue,terminalsKnown:Boolean(expectedFirst&&expectedLast)};
}

function register({name,x,y,key}) {
  if (!stopIds.has(key)) {
    stopIds.set(key,stops.length);
    stops.push([name,x,y,1]);
  }
  return stopIds.get(key);
}

const byCode = new Map();
for (const relation of relations) {
  const {tags,members} = relation;
  const code = routeCode(tags);
  if (!code || !members?.length) continue;
  // The archived bounding-box export also contains a few neighbouring cities' local routes.
  if (/高邮|扬州|仪征|溧阳客运|镇江江天/.test([tags.operator,tags.network].join(' ')) && !/南京/.test(tags.name ?? '')) continue;
  const main = direction(relation);
  if (!main) continue;
  const pair = members.filter(m => m.role === 'backward_stop').length >= 2 ? direction(relation,true) : null;
  if (!byCode.has(code)) byCode.set(code,[]);
  byCode.get(code).push(main);
  if (pair && !sameName(pair.rows[0].name,main.rows[0].name)) byCode.get(code).push(pair);
}

const lines = [];
const isReturn = (a,b) => a.osmId===b.osmId ||
  (a.terminalsKnown&&b.terminalsKnown&&!sameName(a.f,a.t)&&sameName(a.f,b.t)&&sameName(a.t,b.f));
const pack = ({rows,...d}) => ({...d,s:rows.map(register)});
for (const [code, directions] of byCode) {
  directions.sort((a,b)=>Number(a.partialStops)-Number(b.partialStops)||Number(a.trackIssue)-Number(b.trackIssue)||b.rows.length-a.rows.length);
  const main = directions.shift();
  const pairIndex = directions.findIndex(option=>isReturn(main,option));
  const pair = pairIndex<0 ? null : directions.splice(pairIndex,1)[0];
  const k = /^(Y|夜)/i.test(code) ? ['night'] : /^D\d/i.test(code) ? ['express'] : [];
  lines.push({c:code,k,...pack(main),...(pair ? {returnDirection:pack(pair)} : {})});
  for (const other of directions) {
    if ([main,pair].some(option => option && sameName(option.f,other.f) && sameName(option.t,other.t))) continue;
    lines.push({c:code+'（'+other.f+' → '+other.t+'）',searchAliases:[code],k,...pack(other)});
  }
}
if (!lines.length) throw new Error('No bus routes with named stops in the OpenStreetMap extract.');

const output = {
  attribution:'© OpenStreetMap contributors',
  source:'https://www.openstreetmap.org/copyright',
  license:'https://opendatacommons.org/licenses/odbl/1-0/',
  snapshotDate,stops,lines
};
fs.writeFileSync(path.join(__dirname,'..','routes.json'),JSON.stringify(output)+'\n','utf8');
console.log(JSON.stringify({routes:lines.length,directions:lines.length+lines.filter(l=>l.returnDirection).length,stops:stops.length}));
