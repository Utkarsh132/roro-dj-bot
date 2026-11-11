import 'dotenv/config'
import {readFile,writeFile} from 'node:fs/promises'
import {db} from '../src/lib/db'
async function main(){
 const folder='/Users/utkarshrv/.codex/local-evaluations/implementation-20261012T184357Z';const a=JSON.parse(await readFile(folder+'/accounts.json','utf8')).A;const state=JSON.parse(await readFile(folder+'/probes/playback-track.json','utf8'))
 const url=new URL(process.env.DATABASE_URL!);if(url.hostname!=='127.0.0.1'||url.port!=='55434')throw Error('Local only')
 const track=await db.track.findUniqueOrThrow({where:{id:state.id}});if(track.producerId!==a.id||!track.previewAssetId)throw Error('Own processed fixture required')
 const master=await db.asset.findUniqueOrThrow({where:{id:track.masterAssetId!}});if(!['PRIVATE','RESTRICTED'].includes(master.visibility))throw Error('Never expose a master')
 const template=await db.licenceTemplate.upsert({where:{key:'implementation12-playback-only'},create:{key:'implementation12-playback-only',name:'Synthetic local verification only',summary:'Disposable playback test. No purchase.',bodyMarkdown:'Synthetic local test fixture. No purchase or licence is issued.',isSystem:false},update:{}});await writeFile(folder+'/probes/playback-template.json',JSON.stringify({id:template.id,key:template.key}),{mode:0o600})
 await db.trackLicenceOption.upsert({where:{trackId_name:{trackId:track.id,name:'Synthetic local verification only'}},create:{trackId:track.id,templateId:template.id,name:'Synthetic local verification only',priceMinor:1000,currency:'EUR'},update:{}})
 console.log({private_master_preserved:true,synthetic_tier_only:true,status:track.status});await db.$disconnect()
}
main().catch((e)=>{console.error({name:e.name,code:e.code,message:String(e.message).split('\n').at(-1)});process.exitCode=1})
