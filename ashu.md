# Ashu’s RORO training guide

## Your first assignment

Write **20 original, reviewed conversations** that teach RORO to explain music technology and reason from evidence. Start with two examples, validate them, and ask Utkarsh to check the format and quality before writing the other 18. Each example needs a user question, the response you want the chatbot to give, and a matching metadata record. Leave your records as drafts for Utkarsh’s review.

| Count | Category | What to write |
| ---: | --- | --- |
| 4 | theory | Practical questions about tempo, meter, key or chord function. State assumptions and show calculations where they help. |
| 2 | terminology | Plain-English comparisons such as clipping and limiting, or mono and stereo. |
| 3 | equipment | Explain equipment or software workflows. Name a model/version when the answer depends on it and record a primary source. |
| 4 | troubleshooting | Give a safe check, explain what the results suggest, and offer a reversible next step. |
| 3 | measurement | Interpret values the user supplied. Include units and distinguish those values from measurements RORO actually made. |
| 2 | clarification | Help when key facts are missing. Ask the minimum useful question and give a safe conditional starting point when possible. |
| 2 | evidence | Draw a bounded musical conclusion from a supplied observation. Include an alternative explanation if the evidence supports more than one. |

Edit the files under [the technical contribution directory](backend/training/collaboration/technical/). Put creative collaboration requests in a separate note for Snehil or Utkarsh. Utkarsh owns the assembler, shared settings, serving configuration, model, artifacts, deployment, approval metadata and hidden evaluation material. Leave the website, runtime databases, chats, uploads and historical training sets alone.

## Write evidence-grounded answers

- Label any numeric result as **user-supplied**, **measured by a tool**, or **derived**. State the method or assumption for a derived result. Treat anything else as a hypothesis.
- Give honest limits when the user has supplied only a description. A description alone cannot establish the BPM, key, instruments, actual levels or what a recording sounds like.
- Link the device maker’s manual or official help for a device-, plugin- or version-specific claim. Record the model/version, section, and date checked in the private review notes if the metadata reference only fits the link. Write an original explanation of the relevant fact.
- Use only authorized audio and reviewed annotations. A source URL can explain a factual claim. Permission to copy the source’s text, examples or audio requires separate evidence.
- Quarantine an uncertain example in your own notes for reviewer discussion. Keep it out of the JSONL batch until the source, permissions and answer are clear.

### Good and bad examples

| User question | Good target | Bad answer and reason |
| --- | --- | --- |
| Four bars of 4/4 at 120 BPM. How many seconds? | “Eight seconds if BPM counts quarter notes. Four bars contain 16 beats, and each beat takes 0.5 seconds.” | “Seven seconds, and it sounds too fast.” Wrong arithmetic and an unsupported listening claim. |
| My track gets thinner when I switch to mono. Is it phase cancellation? | “It could be. Compare at matched listening levels, then bypass the stereo widening on one suspect track and check what returns. If the bass returns only when you bypass it, that points toward the widening as a contributor. Check stereo and mono again before committing.” | “Your kick is out of phase. Flip it.” Assigns a cause without evidence and skips the check. |
| My DAW shows an EQ boost of +4 dB at 200 Hz. Is the sample muddy? | “+4 dB at 200 Hz is an EQ setting you supplied. The sound depends on the source, the width of the boost, and the mix. Try bypassing it and compare at matched level before deciding.” | “I heard mud at exactly 200 Hz.” Invents a listening result. |

### Copyable example

This illustrates the supported role order and two files. If the starter already contains it, choose a different ID **and scenario** for your own work. **examples.jsonl** and **metadata.jsonl** each store one complete JSON object per line.

**examples.jsonl**

~~~json
{"id":"technical-meter-bars-001","messages":[{"role":"user","content":"How many seconds are three bars of 3/4 at 90 BPM if the beat is a quarter note?"},{"role":"assistant","content":"Six seconds. Three bars of 3/4 contain nine quarter-note beats, and at 90 BPM the total is 9 × 60 ÷ 90 = 6 seconds."}]}
~~~

**metadata.jsonl**

~~~json
{"id":"technical-meter-bars-001","category":"theory","group_id":"technical-meter-bars","split":"train","source":{"kind":"original","reference":"Author-written synthetic meter example, arithmetic checked by hand.","rights":"original"},"review":{"status":"draft","reviewer":null}}
~~~

These are contribution records. The assembler exports only the **messages** field for the trainer and keeps your ID and review metadata out of its input.

For follow-ups, add the next user message and the desired assistant answer to the same **messages** array. Use each role in turn and finish with an assistant answer. If you also create a paraphrase or related example as another row, use the same **group_id** and split for the whole family.

### Source and provenance checklist

- [ ] The user scenario and response are original or supported by documented permission for this use.
- [ ] Any manual or official guide is identified by URL, product/version, section and access date in the source notes.
- [ ] Measurements include units and attribution. A suggested check has no invented result.
- [ ] Real audio, log extracts, personal chats and user IDs are absent from this contribution.
- [ ] The metadata ID matches the response ID, and related examples share one group and split.
- [ ] Source and review fields accurately reflect this draft. Leave approval to Utkarsh.

### Technical evaluation rubric

Score each item **0** for a material failure, **1** for partial, and **2** for fully met. Write one sentence explaining each score or suggested change.

1. **Correctness.** Sound music theory, arithmetic, units and device facts.
2. **Evidence.** Claims are supported by the supplied values or authorized tool results. Uncertainty is explicit where needed.
3. **Practicality.** The next step is specific, safe, reversible and tied to an expected observation.
4. **Constraints.** The answer respects the user’s equipment, goal, time and known settings. A clarification is narrow and useful.
5. **Communication.** A beginner can understand what to try and why.

Any invented measurement, unsupported listening claim, copied content or unsafe action blocks approval regardless of score. For model comparison, label outputs A and B before reviewing, score both on the same prompts, and discuss disagreements with Utkarsh using the actual answers.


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
   TASK_BRANCH=codex/ashu/technical-examples-tempo
   git fetch origin
   git branch -r --list "origin/$BASELINE"
   git switch -c "$TASK_BRANCH" "origin/$BASELINE"
   ~~~

   If the branch list is empty, confirm the baseline name and access with Utkarsh. Avoid switching branches with uncommitted edits. Keep an existing unfinished task on its own branch or use a separate clone.

3. Add the paired records in your directory. Use unique, stable **technical-...** IDs and keep originals, paraphrases, revisions and related variations together under one group and split. Put new starter assignments in **train** unless Utkarsh assigns a validation or test group. The approved splits are **train** for fitting, **valid** for checking during a run, and **test** for evaluating a finished candidate. Never copy a test prompt, expected answer or close paraphrase into training. Utkarsh controls the separate final holdout and shares only the results needed for review. Keep all private chats, user identifiers, unpublished uploads and credentials outside Git. Read the [shared workflow](training-collab/README.md) for the full data contract.

4. Validate and read the complete diff.

   ~~~sh
   python3 backend/training/collaboration/dataset.py validate
   python3 -m unittest discover -s backend/training/collaboration/tests -q
   git status --short
   git diff --check
   git diff -- backend/training/collaboration/technical
   ~~~

   The validator checks structure, roles, IDs, metadata, duplicates and split consistency. It cannot certify rights, accuracy, originality or quality. Check every added prompt, response and reference yourself.

5. Stage only the intended data files, double-check what you staged, then make a small commit. This stages new edits in tracked or existing path files. Add **preferences.jsonl** explicitly only when your change includes reviewed preference records.

   ~~~sh
   git add -- backend/training/collaboration/technical/examples.jsonl backend/training/collaboration/technical/metadata.jsonl
   git diff --cached --check
   git diff --cached --stat
   git diff --cached
   git commit -m "Add draft technical training examples"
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
   git switch -c codex/ashu/technical-examples-next-topic "origin/$BASELINE"
   ~~~

### Owner-controlled submission when write access is unavailable

Commit your reviewed data locally as above. Make a patch for Utkarsh from your task branch using the current approved base. Check that the patch contains only your intended contribution and keep it outside the repository until you send it through an approved private channel. Utkarsh imports it into a new integration branch, runs validation and opens or reviews the pull request. Never send the full development folder, private dataset, account details or a model artifact with a patch. Refer to the [shared workflow](training-collab/README.md) for the actual GitHub protection status and access process.

~~~sh
git format-patch --stdout "origin/$BASELINE"..HEAD > ../technical-review.patch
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
