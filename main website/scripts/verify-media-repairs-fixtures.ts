import 'dotenv/config'
import { readFile, writeFile } from 'node:fs/promises'
import { db } from '../src/lib/db'
import { getEnv } from '../src/lib/env'
import { getStorage } from '../src/lib/storage'
import { issueDownloadGrant } from '../src/server/services/asset-service'
import type { SessionUser } from '../src/lib/auth'
async function main() {
const receipt=JSON.parse(await readFile('../backend/evaluation/website-repairs-backup-2026-10-11.json','utf8'))
const testRoot=receipt.private_test_dir
const url=new URL(getEnv().databaseUrl)
if(!['127.0.0.1','localhost'].includes(url.hostname)) throw new Error('Only local test data is allowed.')
const accounts=JSON.parse(await readFile(`${testRoot}/accounts.json`,'utf8'))
const media=JSON.parse(await readFile(`${testRoot}/media.json`,'utf8'))
const actor=await db.user.findUniqueOrThrow({where:{id:accounts[0].id}})
if(!actor.email.startsWith('repairs20261011.') || media.asset.ownerId!==actor.id) throw new Error('Disposable ownership mismatch.')
const issued=await issueDownloadGrant(actor as SessionUser,{assetId:media.asset.id,userId:accounts[1].id,reason:'Disposable range-transfer verification',maxUses:1,ttlSeconds:60})
const expired=await issueDownloadGrant(actor as SessionUser,{assetId:media.asset.id,userId:accounts[1].id,reason:'Disposable expired-grant verification',maxUses:1,ttlSeconds:60})
await db.downloadGrant.update({where:{id:expired.grant.id},data:{expiresAt:new Date(Date.now()-1000)}})
const legacy=await getStorage().signedDownloadUrl(media.asset.storageKey)
await writeFile(`${testRoot}/grants.json`,JSON.stringify({issued:{id:issued.grant.id,token:issued.token,expiresAt:issued.expiresAt},expired:{id:expired.grant.id,token:expired.token},legacy},null,2),{mode:0o600})
console.log(JSON.stringify({disposable_grants:2,asset:media.asset.id,expires:issued.expiresAt}))
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>db.$disconnect())
