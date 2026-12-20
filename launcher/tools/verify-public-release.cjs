const fs=require('fs'),path=require('path'),crypto=require('crypto');
const root=path.resolve(__dirname,'..'),version=require('../package.json').version;
async function get(url,json=false){const r=await fetch(url,{headers:{'User-Agent':'Astral-release-verification'},signal:AbortSignal.timeout(45000)});if(!r.ok)throw Error('HTTP '+r.status+' '+url);return json?r.json():Buffer.from(await r.arrayBuffer());}
(async()=>{
 const base='https://github.com/FadeVIP/astral-launcher-downloads/releases/latest/download/';
 const release=require('../src/launcher-update.cjs').verifyRelease(await get(base+'astral-launcher-update.json',true),fs.readFileSync(path.join(root,'assets/launcher-update-public.pem')));
 if(release.version!==version)throw Error('Latest launcher is '+release.version);
 const pack=require('../src/pack-update.cjs').verifyManifest(await get(base+'astral-pack-manifest.json?verify='+Date.now(),true),fs.readFileSync(path.join(root,'assets/pack-update-public.pem')),require('../pack.json'));
 const local=require('../src/pack-update.cjs').verifyManifest(JSON.parse(fs.readFileSync(path.join(root,'assets/pack-manifest.json'))),fs.readFileSync(path.join(root,'assets/pack-update-public.pem')),require('../pack.json'));
 if(JSON.stringify(pack)!==JSON.stringify(local))throw Error('Remote pack differs');
 const meta=await get('https://api.github.com/repos/FadeVIP/astral-launcher-downloads/releases/latest',true);
 const exe=meta.assets.find(a=>a.browser_download_url===release.url);
 if(!exe||exe.size!==release.bytes||exe.digest!=='sha256:'+release.sha256)throw Error('Published EXE digest differs');
 const atmosphere=pack.files.find(f=>f.path==='mods/astral-atmosphere-0.1.0.jar');
 const bytes=await get(atmosphere.url);if(bytes.length!==atmosphere.bytes||crypto.createHash('sha256').update(bytes).digest('hex')!==atmosphere.sha256)throw Error('Published atmosphere differs');
 console.log('VERIFIED_PUBLIC_LAUNCHER',release.version,'PACK',pack.revision,'ATMOSPHERE_SHA256',atmosphere.sha256);
 for(const page of ['', 'download.html']){
  const html=(await get('https://astral-mine-web.vercel.app/'+page)).toString();
  if(!html.includes(release.url))throw Error('Site deployment pending: '+(page||'index'));
  console.log('VERIFIED_SITE',page||'index');
 }
})().catch(e=>{console.error(e.message);process.exitCode=1;});
