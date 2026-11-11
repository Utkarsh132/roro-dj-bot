import 'dotenv/config'
import { readFile,writeFile } from 'node:fs/promises'
import { db } from '../src/lib/db'
import { issueSystemDownloadGrant } from '../src/server/services/asset-service'
async function main() {
const dir='/Users/utkarshrv/.codex/local-evaluations/implementation-20261012T184357Z'
const accounts=JSON.parse(await readFile(dir+'/accounts.json','utf8'));const state=JSON.parse(await readFile(dir+'/live-state.json','utf8'))
const url=new URL(process.env.DATABASE_URL!);if(url.hostname!=='127.0.0.1' || url.port!=='55434') throw new Error('Local fixture only')
const asset=await db.asset.findUniqueOrThrow({where:{id:state.large_asset}});if(asset.ownerId!==accounts.A.id)throw new Error('Fixture owner mismatch')
const grant=await issueSystemDownloadGrant({assetId:asset.id,userId:accounts.B.id,reason:'implementation12 synthetic grant test',maxUses:1,ttlSeconds:900})
await writeFile(dir+'/probes/grant.json',JSON.stringify({id:grant.grant.id,token:grant.token,asset:asset.id}),{mode:0o600})
console.log(JSON.stringify({synthetic_grant_created:true,maxUses:1}));await db.$disconnect()

}
main().catch(()=>{console.error("Synthetic grant setup failed");process.exitCode=1})
