---
title: Check the evidence behind a weather question with a research tree
nav_title: Research trees
description: Inspect local data and test a hypothesis in chat, then use a research tree to compare explanations and reproduce results where the data lives.
order: 7
---

# Check the evidence behind a weather question with a research tree

Do forecast errors vary across weather stations? Start by sending your question or a folder path in chat. Open a research tree when you want to keep several explanations, record corrections or track experiments.

## Start in the chat box

[Install the desktop app](../start/install.md), open a local project chat in **Standard mode** and turn on **Research Brainstorm** beside the chat box. Describe a question or specify your materials there. The research library, GitHub tracking and brainstorming connect to the session automatically. You can start without creating a tree or filling out a plan.

- If you have an idea, [connect a model](../start/models.md) and ask “How can I separate forecast errors from changes in station coverage? What observations could rule out each explanation?” Check which observations each test needs.
- If your materials share a folder, send `Find papers and scripts about precipitation in "./Field Notes". List only.` Replace the folder with your actual path. Keep the list open and ask “Read the scripts you found.” The local reader checks matching versions from the list and shows filenames and line numbers without running the scripts. For papers, ask “Read the papers you found.” See [folder scope and preview limits](./weather-research.md#folder-sources).
- For a specific private paper, write `Local only` on the first line and the PDF path on the next line in the same message. Other model-assisted studies may send questions and selected excerpts to the current model. Process restricted cluster data on the cluster and keep it out of chat and notes.
- To inspect local data, send the line below with your own path. This also works with **Research Brainstorm** off.

```text
Data folder: "D:\weather\paired"
```

Check the relative paths, table headers or dataset metadata. The data inventory includes eligible subfolders and selects up to four tables and datasets combined. Narrow the folder if the list is incomplete. The inventory reads only headers for tables. While the inventory is still active, ask “What columns are available?”

If all the data files are CSV or TSV tables and the inventory is complete, follow up with `Propose and test a hypothesis`. You can also put that request on the line below the folder path and send both together. This check reads rows when you explicitly ask for a test.

A table with just one identifiable pair of observation and forecast columns, such as `obs` and `forecast`, allows an initial paired comparison. Review the valid pairs, missing values and direction of error. If the roles are unclear, name the columns and reference using the actual headers. Limit any conclusion to the stations and times represented in the sample.

## Inspect an automatically recorded research tree

Expand **Research plan** near the chat box to check the question, alternative explanation and test. Open **Brainstorm** at the top right to see progress and choose **Back to research chat** to continue. Viewing progress makes no additional model calls.

- **When a plan arrives**, the research tool can record an accepted plan in the tree as unverified. Select **Recorded automatically** and the node count to inspect it. Proposed steps and lists of papers or repositories cannot establish that a test ran. Open **Research path** to check each tool result. Later steps can still be interrupted after a receipt arrives.
- **Work from sources.** When a completed study returns a report, its card shows **Research tree** and a node count. Open it, select a hypothesis and use **Check source** to trace a passage. Recheck missing or expired sources. A folder inventory alone cannot establish a claim. If a save is unconfirmed, inspect the project list before retrying. You can still read the report in chat.
- **Choose a topic yourself.** To start a project before adding sources, send the line below in the same chat box. Send paths, attachments or excerpts separately.

```text
Research tree: At the same forecast lead time, could changes in sample coverage explain differences in errors across stations?
```

Send `Research tree` in the same conversation to reopen the current project. Use the selector at the top to switch projects. Sending `Research tree: …` with a new title creates a separate project. To revisit existing evidence, check the node number, return to chat and send `Research tree #2: Does the difference persist with only the stations common to both samples?` Replace `2` with the actual number. Opening a branch draft makes no model call. **Brainstorm → History and advanced controls** lets you set scope or attach records to a particular node manually.

A question in Chinese can produce Chinese plan and tree labels even in an English interface. On an eligible English node, choose **Translate to Chinese**, check the model and select **Translate this node**. This sends the selected node’s English text to that model once and may use quota. Use **View original** to compare. If translation is unavailable or fails, the original remains visible. The translation leaves the exported text unchanged.

Questions, notes and attached results stay in local project storage. Switching sessions releases temporary materials. If results are hidden on reopening, run a study with the same source versions to recheck their location and content. **Export notebook** saves a Markdown snapshot with notes, source locations and resource records. Keep it within the project’s access boundaries.

## Revisit earlier decisions in a long chat

**Research Brainstorm** leaves session memory settings unchanged. In a supported local CLI session, open **Context**, select the current memory mode and choose **Billion Context**. Earlier exchanges are archived locally for this session only. When you return from another view, wait for the status check. If you see **Awaiting CLI**, the next ordinary text message will connect the session. If the settings are still saving, the draft stays in the box. Send it again once saving finishes.

To let the current model read earlier excerpts, notes or tool results from this chat, first check whether you can share them. Wait until the reply finishes and the queue is empty. Select **Allow for next message** and send within five minutes. Cancelling after sending also uses that permission. Check exact figures against the original materials and the evidence in the tree. [Learn about session memory and history access](../desktop/sessions.md#session-memory).

## Optional steps for comparing and revising branches

1. Select the root question and choose **Add a branch or note**. Save “Do errors still differ at the same stations and valid times?” as a **Direction**. Choose **Go to root** and add “Do seasonal gaps change the mix of samples?” as a second direction. Click **Compare branches**, select the other node and inspect which samples each uses.
2. Add a **Research note** for a data dictionary version or quality filter. Mark a condition needed throughout that branch as a **Required premise**. Enable **Share within project** if other branches need it. **Prioritize** changes the order. **Pause further work** blocks new explorations along that path.
3. Select **Continue here**, then review the question and shared notes. Leave the model off. Add up to four **Research directions**, one per line. Choose **Start exploration** to organize the paths locally.
4. If the lead time or missing value rule was wrong, select the original note and add a **Correction**. The old node, descendants and runs that used it are marked **Recheck after revision**. Recalculate on the new branch and keep the original for comparison.

**To explore with a model**, check permission to send the question, directions and selected notes before enabling it for this run. Leave directions blank to let the agent plan. **Use checked sources** requires a current grant. Local-only sources and paths that depend on compute receipts stay local. **Question only** keeps findings unverified.

Review calls, tokens, concurrency and time under **Limits for this run**. A run permits up to 12 calls with at most two tasks in parallel. Planning, independent reviews, retries and corrections use this budget. Choose **Stop** to interrupt a run. In the same session before the deadline, select the stopped run and expand **Resume this run** to confirm the model and remaining budget.

Under **Findings**, inspect citations, reasoning and calculations. The reviewer calls the same model separately. Check each observation or counterexample against the original text and independent sources. Copies of one source count once. Leave insufficient or conflicting evidence unverified or disputed. Use **Follow up on this source** to continue. Keeping a path does not strengthen its evidence. Proposed experiments still need to be run.

## Optional steps for running experiments where the data lives

For rainfall totals or paired forecast thresholds, see [weather forecast checks](./weather-research.md). To associate a computation and its resource use with a node, continue below.

### Reserve and export

Select a node and open **Experiments & resources**. Allocations are tracked in the project. A site ID does not log you in or book equipment.

- With **Own equipment**, enter the site ID and goal, then choose **Set local limits**. You can use `local` for your computer.
- For an **External allocation**, choose **Save request**, then **Export request** and apply through the provider’s channel. Under **Allocation → Record allocation decision**, record the actual grant, expiry or rejection from the decision record. Pending, rejected, expired and withdrawn allocations block new reservations.
- The **File index** stores metadata such as site references, versions and sizes. Indexed sizes count toward storage use. Omit passwords and links containing credentials.

Under **Node experiments**, select **Regional model errors**. Choose **Reserve experiment** with resources you have available. Expand the reservation, choose **Export compute plan** and download `research_compute.py`. For Slurm, also download `research_slurm.py`. Release a reservation only if the job never started. For agents supporting project skills, save the panel’s `SKILL.md` as `.agents/skills/research-tree/SKILL.md` in the project.

### Align the samples first

Keep the originals and a record of conversions. Standardize station IDs, variables and units. Match observations, baseline and candidate by forecast initialization and lead time. Export a separate plan for each lead time. Convert documented missing codes to empty fields. A value such as `-999` will otherwise enter the calculation as a number.

Use a UTF-8 CSV or TSV with these columns in order, one sample per line. Each `region,station,time` combination must be unique. Include `Z` or a UTC offset in timestamps. Changing the offset for the same instant or assigning another season cannot make a duplicate unique. Use consistent units throughout. The script uses the supplied season labels. A missing observation or prediction counts toward `missing`. Only complete pairs receive scores.

```text
region,station,season,time,unit,observed,baseline,candidate
```

### Choose direct execution or Slurm

On a machine authorized to read the data, use Python 3.9 or newer with SQLite. On Windows, substitute `python` for `python3`. Below, `PLAN.json` is the unchanged exported plan and `INPUT.csv` is your aligned input. Use a new output filename for each reservation. Keep the temporary duplicate index within the permitted storage environment. The built-in methods use a single CPU process and can run with zero GPUs.

**Direct local run.** The `verify` command reads the plan, input and receipt again, recalculates the result and checks each field.

```sh
python3 -I -B research_compute.py run PLAN.json INPUT.csv NEW.json
python3 -I -B research_compute.py verify PLAN.json INPUT.csv NEW.json
```

**Direct run on an external Linux host.** The job ID comes from `--job-id` first, then `SLURM_JOB_ID`, `PBS_JOBID` or `LSB_JOBID`, in that order. The fallback is `local`. External allocations reject `local`. Without these scheduler variables, obtain the actual site job ID and replace `REAL_JOB_ID` in both commands.

```sh
python3 -I -B research_compute.py run PLAN.json INPUT.csv NEW.json --job-id REAL_JOB_ID
python3 -I -B research_compute.py verify PLAN.json INPUT.csv NEW.json --job-id REAL_JOB_ID
```

**Slurm.** Use a node with `sbatch` and `sacct`. Keep the compute and scheduler scripts together. Include `research_grid.py` for grids. Compute nodes need access to the Python executable, scripts, plan, input and output directory. Preview first. Keep paths printed in the preview at the site.

```sh
python3 -I -B research_slurm.py PLAN.json INPUT.csv NEW.json
```

Check paths, resources and authorization before submitting once.

```sh
python3 -I -B research_slurm.py PLAN.json INPUT.csv NEW.json --submit
```

Keep the `.cloudspire-*.request` and `.cloudspire-*.job` markers in the plan directory. If you use `--ledger DIR`, specify the same existing shared directory for every invocation. Keep the plan, paths and input unchanged while queued. Once you receive an ID, check the scheduler record using the original paths.

```sh
python3 -I -B research_slurm.py PLAN.json INPUT.csv NEW.json --status
```

- `submitted` means accepted or still in progress. For `unknown`, check the original job. If the submission response was lost, confirm the ID with the site, then append `--job-id REAL_JOB_ID` to the status command and substitute that ID. Avoid switching directories to resubmit.
- A plain `--status` checks accounting without repeating the calculation. Stop polling on `state=COMPLETED` with `reason=verification-required`. The result stays `unknown` and the command exits with code 1 until you verify the receipt.
- On an authorized compute node with enough budget, append `--verify` to the status command. For a combined receipt you can import, use `--handoff RETURN.json`. Choose one option and run it once. Both read the inputs again and repeat the calculation.
- A `COMPLETED` scheduler record, zero exit code and signal, and a successful replay yield `finished` with `receiptVerified=true`. If verification fails, keep the ticket, receipt and accounting record for review.

### Attach an authorized result to its node

Check whether group names, derived metrics and solution vectors may leave the site. If allowed, return to the original project, node, site and reservation. Choose **Import receipt** and select the result JSON, up to 512 KiB. The app checks the plan and digest, then retains the summary, fingerprints, environment and job ID. Keep the original input and full result at the site. Changing line endings changes the input digest.

Compare overall and grouped mean absolute error (MAE), root mean square error (RMSE), valid sample counts and missing values. Check whether any gains are confined to certain stations or seasons. On reopening, choose **Recheck receipt and view details** and select the same JSON. Details stay in this view. Rechecking adds no nodes. A `verified` result establishes reproducibility for the supplied input. The comparison and hypothesis still need review.

Separately record the actual job ID, terminal state, elapsed seconds, exit code and supporting record. Choose **Awaiting confirmation** if the state is unclear. Importing a receipt leaves accounting open. For missing pairs, data leakage or a failed job, check the experiment’s **Correction** branch. Use a new reservation for a rerun and keep the original record.

## Synthetic exercises for format checks only

Use a separate practice project to check excerpt, plan and receipt formats. Keep these exercises out of research evidence and live demonstrations.

With **Research Brainstorm** on, send this synthetic excerpt separately. Check that you can trace the passage on the study card and still identify the missing northern rule after attaching the study to a node.

```text
Local only
[Southern labeling guide v1]
The south treats seasonal flooding as wetland. The corresponding rule for the north is missing.
[Question]
Can we compare wetland labels directly across the two regions?
```

For local practice, allow one CPU core, zero GPUs, 600 seconds and `10485760` bytes. Use one CPU core, zero GPUs, 60 seconds and `1048576` bytes per reservation. Choose **Download sample input** and export the matching plan for each method. Substitute the sample and a fresh output filename in the direct local commands.

| Method and sample | Format or boundary to check |
|---|---|
| Classification and split checks · `land.csv` | Inspect `result.groups`. In a copy, change a test block from `S2` to the training block `S1`. With a new reservation, check that `leakage` suppresses scores |
| Regional model errors · `ocean.csv` | Check overall results and groups by region, station and season, including MAE, RMSE and missing counts |
| Integer optimization · `mine.json` | Check feasible solutions, the objective and bounded enumeration. Add `--check-glpk` if GLPK is available |
| Polynomial counterexample · `polynomial.json` | Inspect the integer interval and any counterexample. `bounded` means none was found in the specified range |

To process reservations in sequence, append `--also PLAN2.json INPUT2 RESULT2.json` to a direct run or verification command. Give each set its own reservation and output file.
