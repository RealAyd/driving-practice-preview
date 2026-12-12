import {mkdtemp,writeFile,mkdir,symlink,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer,type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {afterAll,beforeAll,expect,it} from 'vitest';
import {withStatic} from '../src/static.js';

let directory:string,server:Server,base:string;
beforeAll(async()=>{
  directory=await mkdtemp(join(tmpdir(),'sim-static-'));
  await mkdir(join(directory,'assets'));await mkdir(join(directory,'integrations'));
  for(const [name,value] of Object.entries({'index.html':'<h1>Simulator</h1>','assets/main-abcdefgh.js':'console.log(1)','assets/model.glb':'model','texture.ktx2':'texture','engine.wasm':'wasm','CNAME':'production.example','robots.txt':'User-agent: *','sitemap.xml':'<urlset/>','integrations/centre-routes.json':'{}'}))await writeFile(join(directory,name),value);
  await symlink('/etc/passwd',join(directory,'outside.txt'));
  server=createServer(withStatic(async(req,res)=>{
    let body='';for await(const chunk of req)body+=chunk;
    res.setHeader('Cache-Control','no-store');res.end(body||'api');
  },directory));
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
  base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async()=>{await new Promise<void>(r=>server.close(()=>r()));await rm(directory,{recursive:true,force:true})});
it('serves HTML without long caching and compresses negotiated content',async()=>{
  const r=await fetch(base+'/',{headers:{'Accept-Encoding':'gzip'}});
  expect(r.headers.get('cache-control')).toBe('no-cache');
  expect(r.headers.get('content-encoding')).toBe('gzip');
  expect(await r.text()).toBe('<h1>Simulator</h1>');
});
it('caches only hashed assets immutably and assigns model, texture, wasm, robots and sitemap MIME types',async()=>{
  expect((await fetch(base+'/assets/main-abcdefgh.js')).headers.get('cache-control')).toContain('immutable');
  for(const [path,type] of [['/assets/model.glb','model/gltf-binary'],['/texture.ktx2','image/ktx2'],['/engine.wasm','application/wasm'],['/robots.txt','text/plain; charset=utf-8'],['/sitemap.xml','application/xml; charset=utf-8']]){
    const r=await fetch(base+path);expect(r.headers.get('content-type')).toBe(type);
    expect(r.headers.get('cache-control')).toBe('public, max-age=3600');
  }
});
it('preserves raw webhook bodies and bypasses static handling for the API and health check',async()=>{
  const raw=' { "event": true } ';
  const r=await fetch(base+'/api/stripe/webhook',{method:'POST',body:raw});
  expect(await r.text()).toBe(raw);expect(r.headers.get('cache-control')).toBe('no-store');
  expect(await (await fetch(base+'/healthz')).text()).toBe('api');
});
it('blocks hidden files, symlink escapes, encoded traversal and CNAME; missing assets stay 404',async()=>{
  for(const path of ['/outside.txt','/.env','/%2e%2e%2fetc/passwd','/CNAME','/missing.js'])expect((await fetch(base+path)).status).toBe(404);
});
it('supports HEAD and honours gzip refusal',async()=>{
  const r=await fetch(base+'/',{method:'HEAD',headers:{'Accept-Encoding':'gzip;q=0'}});
  expect(r.status).toBe(200);expect(r.headers.get('content-encoding')).toBeNull();expect(await r.text()).toBe('');
});
it('sends links into training to the app with the path in ?go=, keeping the query',async()=>{
  for(const [path,location] of [['/practice/moving-off?from=app','/?go=practice%2Fmoving-off&from=app'],['/scenario/brentwood-1/4','/?go=scenario%2Fbrentwood-1%2F4'],['/scenarios/','/?go=scenarios'],['/test/brentwood','/?go=test%2Fbrentwood']]){
    const r=await fetch(base+path,{redirect:'manual'});
    expect(r.status).toBe(302);expect(r.headers.get('location')).toBe(location);
  }
  for(const path of ['/practice/a/b/c','/practice/..%2f..%2fetc','//evil.example/practice','/practice/moving_off'])expect((await fetch(base+path,{redirect:'manual'})).status).toBe(404);
});
it('lets any site read the integration files, and nothing else',async()=>{
  expect((await fetch(base+'/integrations/centre-routes.json')).headers.get('access-control-allow-origin')).toBe('*');
  expect((await fetch(base+'/')).headers.get('access-control-allow-origin')).toBeNull();
  expect((await fetch(base+'/robots.txt')).headers.get('access-control-allow-origin')).toBeNull();
});
