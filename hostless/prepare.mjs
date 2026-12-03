import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
const source='source';
const commit=execFileSync('git',['-C',source,'rev-parse','HEAD'],{encoding:'utf8'}).trim();
const entry=`${source}/server/src/index.ts`;
let text=fs.readFileSync(entry,'utf8');
if(!text.includes('withStatic(')){
  // The API's listener, as the server entry builds it: with the database watch in front (frontDoor) since the
  // reliability work, or the earlier handler. /api/health goes to it like the rest of /api.
  const listeners=['frontDoor(watch,()=>serve)','handler(service,outbox)'];
  const listener=listeners.find(l=>text.includes(`createServer(${l}).listen(config.port,`));
  if(!listener)throw new Error('Server entry changed; review same-origin integration before deploying');
  text="import {withStatic} from './static.js';\nimport {fileURLToPath} from 'node:url';\n"+text.replace(`createServer(${listener}).listen(config.port,`,`createServer(withStatic(${listener},fileURLToPath(new URL('../../dist-sim/',import.meta.url)))).listen(config.port,'0.0.0.0',`);
  fs.writeFileSync(entry,text);
}
fs.copyFileSync('hostless/static.ts',`${source}/server/src/static.ts`);
fs.copyFileSync('hostless/static.test.ts',`${source}/server/test/static.test.ts`);
fs.writeFileSync('source-provenance.json',JSON.stringify({repository:'RealAyd/driving-simulator-vr',ref:process.env.SOURCE_REF,commit,builtAt:new Date().toISOString()},null,2));
