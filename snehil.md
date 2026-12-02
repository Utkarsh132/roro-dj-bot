# Snehil’s RORO training guide

## Your first assignment

Write **20 original, reviewed conversations** that teach RORO to draft, revise and give useful creative feedback. Start with two examples, validate them, and ask Utkarsh to check the format and quality before writing the other 18. Make each answer something you would hand to a collaborator. Record explicit constraints in the user’s request and evaluate the answer against them.

| Count | Category | What to write |
| ---: | --- | --- |
| 3 | lyrics | Original short sections with distinct moods and natural phrasing. Include at least one exact line count. |
| 4 | revision | Two-turn edits to your own drafts that preserve the requested meaning, constraints and voice. |
| 2 | rhyme | Contrasting rhyme families, or a revision that improves a forced rhyme without losing the image. |
| 2 | imagery | Fresh, concrete sensory details for a specified setting. |
| 2 | perspective | A viewpoint change plus an example where the viewpoint must stay fixed. |
| 2 | structure | A vivid verse/chorus contrast or an arrangement with a clearly stated section order. |
| 2 | arrangement | A text beat plan or section-by-section production brief a collaborator could follow. |
| 2 | directions | Genuinely different creative routes for the same brief, with differences in rhythm, imagery or structure. |
| 1 | critique | Quote a short line you wrote and explain one tradeoff in a revision. |

Edit the files under [the creative contribution directory](backend/training/collaboration/creative/). Ashu handles equipment, measurements and technical evidence. Utkarsh owns the assembler, shared settings, serving configuration, model, artifacts, deployment, approval metadata and hidden evaluation material. Leave the website, runtime databases, chats, uploads and prior training sets alone.

## Write useful creative targets

- Use original material or material with explicit permission for training. Keep evidence of permission in the approved private location and use a safe reference in Git.
- Compose from a brief. Released lyrics, copied titles presented as generated work, and scraped catalogues are outside this assignment.
- Before submitting, mark the requested words, exclusions, point of view, output format and exact counts. Check those requirements after every revision. In a follow-up, preserve earlier requirements unless the user changes them.
- Make alternatives differ in a meaningful way. For example, one can be a tightly rhymed first-person verse and another a spacious second-person hook, when the brief allows both.
- Explain taste judgments with an intended effect. Record a wrong count, forbidden word, or switched viewpoint as a concrete error.
- Label beat and arrangement suggestions as text plans. A description cannot produce or prove that anybody listened to a rendered audio file.

### Good and bad examples

| User question | Good target | Bad answer and reason |
| --- | --- | --- |
| Write exactly two first-person lines at an empty laundromat. Exclude “night.” | “I fold my sleeves beneath the buzzing light / I watch the last sock orbit out of sight.” Each slash here marks a line break. | “The night is cold / You’re all alone.” Uses a forbidden word, changes viewpoint and loses the setting. |
| Revise my original hook. Keep its unresolved ending and the train-platform image. | Preserve the platform and open ending. Replace only the generic words with original details that strengthen the beat or voice. | Resolve the story with a reunion and move it to a bar. Changes the user’s central constraints. |
| Give me two directions for a slow beat. | A sparse half-time pocket with dry rim hits and one evolving bass note, and a broken swung groove built around clipped percussion and short call-and-response chords. | “A mellow vibe” and “a chill vibe,” followed by “I generated both tracks.” Little creative separation and a false output claim. |

### Copyable example

If a starter uses a similar brief, choose a different scenario and ID. Place each complete JSON object on its own line. Inside the JSON string, encode a lyric line break as **\n**.

**examples.jsonl**

~~~json
{"id":"creative-lyrics-laundromat-001","messages":[{"role":"user","content":"Write exactly two first-person lyric lines at an empty laundromat. Do not use the word night."},{"role":"assistant","content":"I fold my sleeves beneath the buzzing light\nI watch the last sock orbit out of sight"}]}
~~~

**metadata.jsonl**

~~~json
{"id":"creative-lyrics-laundromat-001","category":"lyrics","group_id":"creative-laundromat","split":"train","source":{"kind":"original","reference":"Author-written prompt and lyrics for a synthetic scenario.","rights":"original"},"review":{"status":"draft","reviewer":null}}
~~~

These are contribution records. The assembler exports only the **messages** field for the trainer and keeps your ID and review metadata out of its input.

When writing a revision conversation, use alternating user and assistant messages ending with the revised answer. Every assistant response in a supervised example should be a valid response to its immediately preceding request. A draft that should be criticized goes in the **user’s** message. Rejected assistant answers belong only in the explicit preference format below.

### Creative evaluation rubric

Score each item **0** for a material failure, **1** for partial, and **2** for fully met. Add a short note tied to a specific line, image or structure choice.

1. **Constraints.** Exact counts, exclusions, chosen format and perspective are respected.
2. **Originality and specificity.** Images suit the brief, earn their place and avoid filler or repeated ideas.
3. **Structure and musical usefulness.** Section roles are clear and voice, rhyme and rhythm support the intended effect. Treat melody fit as open when no melody was provided.
4. **Continuity.** Revisions protect the intended meaning and earlier requirements while changing what the user asked.
5. **Range and critique.** Alternatives are distinct, or critique gives a usable next step and explains a real tradeoff.

Copied material, a violated hard constraint or a false claim of generated audio blocks approval. Treat preferences about tone, imagery, or genre as tradeoffs. For model comparison, review anonymized A/B answers to identical prompts and note disagreements before revealing the model labels.

## Store feedback without teaching the bad answer

Use **preferences.jsonl** for a pair of alternatives you want a reviewer to compare. The conversation in **messages** ends with the request being compared. Put the better response in **chosen**, the failure in **rejected**, and the concrete reason in **reason**. Add a matching record in **metadata.jsonl** with its own ID and a consistent category, group and split. Use a distinct synthetic prompt for this example. The example below belongs only in the preferences file.

~~~json
{"id":"creative-pref-bridge-001","messages":[{"role":"user","content":"Give one original image for a bridge about a power cut in an apartment."}],"chosen":"The hallway clock swallows its last green number.","rejected":"I feel so empty in the dark.","reason":"The chosen line depicts a specific object affected by the power cut. The rejected line gives a generic feeling with no link to the apartment."}
~~~

Preference rows stay separate from the supervised dataset. Never paste the rejected response into an assistant target in **examples.jsonl**. The first 20 assignments are supervised conversations. Preference comparisons are optional review material.

### Creative submission checklist

- [ ] Every scene, passage and line is original or explicitly authorized for this use.
- [ ] The response matches the requested point of view, wording constraints, counts and section form.
- [ ] A revision changes the requested element and keeps the required details.
- [ ] Factual errors and subjective preferences are labeled separately in feedback.
- [ ] An arrangement description is presented as a text plan.
- [ ] Rejected answers live in the separate preference file.


## What training means here

**Dataset preparation** means writing, labeling, checking and reviewing examples. It changes the files you submit. **Evaluation** means testing a fixed model on separate questions and scoring its full answers. **Fine-tuning** means running a trainer that adjusts learned parameters using examples. That comes later, with an approved dataset and compatible hardware.

The **base model** is the starting Gemma text model. A **LoRA adapter** is a smaller set of trained parameters loaded alongside the exact base model it was trained on. We can keep the base and test an adapter separately. An accepted chat can update RORO’s conversation history. The deployed bot does not fine-tune its weights during a chat.

**Training loss** measures how well the training objective was fit. Lower loss can coexist with worse real answers, overfitting, or failures on the other track. We judge improvement on held-out technical and creative prompts using the same baseline, then check the application behavior. A Git merge combines reviewed files and records. Learned model behavior changes through a deliberate training and evaluation run, and the team does not automatically average adapters.

Text fine-tuning can improve explanations, constraints, revisions and advice. Hearing audio, measuring an upload, rendering beats, generating music and singing require their own capabilities. A text response about any of them provides text guidance.

You can write data and run the local validator with Python and Git on an ordinary computer. Leave fine-tuning to Utkarsh after explicit review. See the [guarded training guide](training-collab/TRAINING.md) for a later dry run and supported hardware. The current MLX recipe needs macOS on Apple Silicon with an appropriate separate environment. On Windows or Linux, continue contributing data and evaluations. There is no requirement to buy a GPU, download Gemma, or run the chatbot for this first task.

## Validate and submit

Run the commands below from a Bash-compatible terminal. On Windows, use Git Bash for the Git commands. If Python 3 is available as **python** or **py -3** instead of **python3**, substitute that command in the two validation commands. Run **python3 --version** to check your install. Use the Python version specified in the [shared workflow](training-collab/README.md).

1. Confirm with Utkarsh that your exact GitHub account has been given the intended private-repository access. In a new directory of your choice, clone once and check your starting state.

   ~~~sh
   git clone https://github.com/Utkarsh132/roro-dj-bot.git
   cd roro-dj-bot
   git remote -v
   git status --short --branch
   ~~~

   Both fetch and push for **origin** should show **Utkarsh132/roro-dj-bot**. Stop and ask Utkarsh if the repository cannot be accessed or a URL differs. You can reuse this clone later.

2. Fetch the approved collaboration baseline and create a task branch. Use the branch Utkarsh approved. The initial baseline for the first batch is shown below. Change the task suffix for a different topic.

   ~~~sh
   BASELINE=codex/training-collaboration-20261202
   TASK_BRANCH=codex/snehil/creative-examples-lyrics
   git fetch origin
   git branch -r --list "origin/$BASELINE"
   git switch -c "$TASK_BRANCH" "origin/$BASELINE"
   ~~~

   If the branch list is empty, confirm the baseline name and access with Utkarsh. Avoid switching branches with uncommitted edits. Keep an existing unfinished task on its own branch or use a separate clone.

3. Add the paired records in your directory. Use unique, stable **creative-...** IDs and keep originals, paraphrases, revisions and related variations together under one group and split. Put new starter assignments in **train** unless Utkarsh assigns a validation or test group. The approved splits are **train** for fitting, **valid** for checking during a run, and **test** for evaluating a finished candidate. Never copy a test prompt, expected answer or close paraphrase into training. Utkarsh controls the separate final holdout and shares only the results needed for review. Keep all private chats, user identifiers, unpublished uploads and credentials outside Git. Read the [shared workflow](training-collab/README.md) for the full data contract.

4. Validate and read the complete diff.

   ~~~sh
   python3 backend/training/collaboration/dataset.py validate
   python3 -m unittest discover -s backend/training/collaboration/tests -q
   git status --short
   git diff --check
   git diff -- backend/training/collaboration/creative
   ~~~

   The validator checks structure, roles, IDs, metadata, duplicates and split consistency. It cannot certify rights, accuracy, originality or quality. Check every added prompt, response and reference yourself.

5. Stage only the intended data files, double-check what you staged, then make a small commit. This stages new edits in tracked or existing path files. Add **preferences.jsonl** explicitly only when your change includes reviewed preference records.

   ~~~sh
   git add -- backend/training/collaboration/creative/examples.jsonl backend/training/collaboration/creative/metadata.jsonl
   git diff --cached --check
   git diff --cached --stat
   git diff --cached
   git commit -m "Add draft creative training examples"
   ~~~

6. If Utkarsh confirms you have branch push access, push your **task branch**. In the private repository on GitHub, choose **New pull request** and set the base to **codex/training-collaboration-20261202** (or the approved replacement) and the compare branch to your task branch. Read **Files changed** before opening it. In the description list the category counts, how you verified sources and permissions, the commands that passed, and any review questions. Request Utkarsh’s review. If contributors lack push access, follow the owner-controlled submission process below.

   ~~~sh
   git push -u origin "$TASK_BRANCH"
   ~~~

7. Address review on the same task branch. Edit the exact files, validate again, review the diff, stage, commit and push. The pull request updates with that commit. Utkarsh is the final reviewer and decides what merges and what runs. After approval and merge, check your status, fetch the new approved baseline and create a fresh branch from it for your next task. This refreshes your local **origin/** baseline reference and preserves your previous task branch.

   ~~~sh
   git status --short --branch
   git fetch origin
   git log -1 --oneline "origin/$BASELINE"
   git switch -c codex/snehil/creative-examples-next-topic "origin/$BASELINE"
   ~~~

### Owner-controlled submission when write access is unavailable

Commit your reviewed data locally as above. Make a patch for Utkarsh from your task branch using the current approved base. Check that the patch contains only your intended contribution and keep it outside the repository until you send it through an approved private channel. Utkarsh imports it into a new integration branch, runs validation and opens or reviews the pull request. Never send the full development folder, private dataset, account details or a model artifact with a patch. Refer to the [shared workflow](training-collab/README.md) for the actual GitHub protection status and access process.

~~~sh
git format-patch --stdout "origin/$BASELINE"..HEAD > ../creative-review.patch
~~~

### Common mistakes and recovery

- **JSON error.** Read the named file and line. Check that the object fits on one physical line, strings have double quotes and line breaks inside a string are escaped. Check that commas separate fields.
- **Missing metadata or duplicate ID.** Pair each example with one metadata row, with the exact same ID. For close variants in different splits, pause and agree on the family’s split with Utkarsh.
- **Wrong folder or wrong branch.** Stop, inspect **git status** and save a separate copy of anything you need, including untracked files. Ask Utkarsh to help move the changes to the task branch before staging or pushing. Never use a hard reset or clean command to recover a contribution.
- **Accidental tracked change before committing.** Review **git diff**. Remove only the mistake through your editor. If you have staged it, use **git restore --staged -- PATH** to unstage while retaining the file edits.
- **Mistake already reviewed or committed.** Tell Utkarsh and make a corrective commit on the task branch. For a merged mistake the maintainer can create a revert in a fresh branch. If you discover a secret or private data in a commit, stop the submission and report it immediately so the owner can handle removal and revocation as appropriate.
- **Need the known-good application.** Ask Utkarsh for the approved checkpoint reference and follow the [isolated recovery instructions](training-collab/README.md). Restore into a new directory. Keep your task file and the running chatbot separate.

### End-of-session checklist

- [ ] The branch name and every edited path belong to my task.
- [ ] I checked accuracy, privacy, permissions, duplicates and split assignment.
- [ ] The validator and tests passed, and I reviewed the staged diff.
- [ ] My change is committed locally and, if authorized, submitted as a private pull request or private patch.
- [ ] I left a short note for Utkarsh with open review questions.
