import 'dotenv/config'
import { readFile,writeFile } from 'node:fs/promises'
import { db } from '../src/lib/db'
import { createTrack } from '../src/server/services/track-service'
import { queueTrackAudio } from '../src/server/services/audio-service'
async function main(){
const dir='/Users/utkarshrv/.codex/local-evaluations/implementation-20261012T184357Z';const accounts=JSON.parse(await readFile(dir+'/accounts.json','utf8'));const state=JSON.parse(await readFile(dir+'/live-state.json','utf8'))
const url=new URL(process.env.DATABASE_URL!);if(url.hostname!=='127.0.0.1'||url.port!=='55434')throw Error('Local only')
const actor=await db.user.findUniqueOrThrow({where:{id:accounts.A.id}});const track=(await db.track.findFirst({where:{producerId:actor.id,title:'Implementation synthetic playback'},orderBy:{createdAt:'desc'}}))??await createTrack(actor,{title:'Implementation synthetic playback',genre:'Electronic',bpm:120,isInstrumental:true});const queued=track.previewAssetId?null:await queueTrackAudio(actor,track.id,state.large_asset)
await writeFile(dir+'/probes/playback-track.json',JSON.stringify({id:track.id,slug:track.slug,jobId:queued?.jobId}),{mode:0o600})
console.log({synthetic_draft_queued:true,master_private:true});await db.$disconnect()
}
main().catch(()=>{console.error('Synthetic playback queue failed');process.exitCode=1})
