"""Fresh live-run deterministic findings, preserved original captures elsewhere."""
from app.services.response_contract import contract_for_request,validate_response,task_topic
from app.services.set_planner import plan_for_request,render_plan
from app.services.theory_evidence import evidence_for_request
from app.services.web import needs_web

HISTORY=[{'role':'user','content':'Plan my set gradually. Ask one question at a time. No lyrics. I play house around 124 BPM.'},
 {'role':'assistant','content':'What feeling?'},
 {'role':'user','content':'It is an opening slot lasting 45 minutes, for a room still filling up.'}]
TASK='Give me a complete 45-minute set plan now, with a warm start and a modest build. Keep it under 180 words.'

def test_numbered_duration_full_plan_overrides_guided_and_inherits_known_inputs():
 contract=contract_for_request(TASK,HISTORY,initial_guided=True,initial_no_lyrics=True)
 assert not contract.question_only and contract.no_lyrics
 assert task_topic(HISTORY[0]['content'])=='set'
 plan=plan_for_request(TASK,HISTORY)
 assert plan['genre']=='house' and plan['duration_minutes']==45
 assert plan['bpm_range']=={'low':124,'high':124}
 assert max(p['energy_target_1_to_10'] for p in plan['phases'])==5
 assert not validate_response(render_plan(plan,TASK),contract)

def test_second_line_limit_has_an_identifiable_target():
 history=[{'role':'user','content':'Rewrite exactly two original lyric lines in second person. Lyrics only: "I wait beside the ferry" / "My tea spills on the rail".'},
  {'role':'assistant','content':'You wait beside the ferry\nYour tea spills on the rail'}]
 task='Keep both images and the second-person viewpoint. Make the second line exactly five words. Return both lyric lines only.'
 contract=contract_for_request(task,history,initial_lyric_permission=True)
 assert [(r.amount,r.target) for r in contract.constraints if r.rule=='words_per_lyric_line']==[(5,'2')]
 assert not any(r.rule=='words' for r in contract.constraints)
 assert not validate_response('You wait beside the ferry\nYour tea stains the rail',contract)
 assert any(v.rule=='words_per_lyric_line' for v in validate_response('You wait beside the ferry\nYour tea spills on the rail',contract))

def test_release_notes_are_not_chord_notes():
 assert not evidence_for_request('Search for the official release notes of a music app called Flarpsnazzle Studio 99.')
 assert evidence_for_request('Spell A minor. Search for the official release notes of a music app called Flarpsnazzle Studio 99.')[0].status=='success'

def test_history_boundary_is_not_a_current_trend_request():
 assert not needs_web('Explain one historical role of the Roland TR-808 in hip-hop production, and distinguish that history from a claim about what producers are using today.')
 assert needs_web('Explain the history and tell me what producers are using today.')
 assert needs_web('Search for history and current TR-808 usage.')
