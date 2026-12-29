---
title: Check a weather forecast against a target
nav_title: Forecast checks
description: Test a rainfall total and a paired forecast, inspect the evidence, and repeat the calculations on Linux or an HPC cluster.
order: 6
---

# Check a weather forecast against a target

A candidate forecast has lower mean absolute error (MAE). Did it improve by at least 1 K? Four synthetic observations and paired predictions let you check both statements by hand. Neither calculation requires a model.

## Work directly with local files

Send the path to a folder of papers in the local desktop chat box. To have the agent propose and critique hypotheses from selected excerpts, turn on **Research Brainstorm** first. Optionally add a question on a new line. Expand the research record to check the original evidence. Export any records you need before sending a calculation.

For a UTF-8 rainfall table with hourly end times, send these two lines in the same box, replacing the second line with your actual file path. Local calculations work with Research Brainstorm off.

```text
Local trial, threshold 250 mm, end 2021-07-20T12:00Z
D:\Research\rainfall.csv
```

Use the header `end_time,amount_mm`. Send up to four files for the same window, one path per line. You can omit the end time if there is exactly one consecutive 24-hour window. When asked, supply the threshold or an end time with a time zone in the same box. The agent never guesses the threshold from a paper. The detailed form below lets you inspect individual rows.

## Choose where the data stays

1. In the **local desktop app**, select an active project session. On a fresh installation, choose **New project** next to **Projects**, select **Use existing folder**, pick an empty local practice directory in **Source folder**, then select **Create project**. There is no need to send a message.
2. Expand **Research** in the sidebar and open **Research Brainstorm**. Under **Research session**, select **Enable for this session**, then **Local calculation**. Paper, GitHub, memory and insight features can stay off.
3. Start with the synthetic samples below. Export any results you want to keep before closing the window or changing sessions, which clears the temporary preview.

- **Samples you may process on this device** can be typed or imported. The local service calculates the result without calling a model, the paper library or GitHub.
- **Samples restricted to Linux or an HPC cluster** can go straight to [Run where the data lives](#offline) without opening the desktop app. Share only approved settings. Keep samples, internal paths, site names, reports and figures within that environment.

## Check the time window with rainfall

1. Choose **24-hour rainfall** and **Use synthetic sample**. The header is `end_time,amount_mm`. Each row measures the rain in millimetres during the hour **ending at that timestamp**. Convert running accumulations since forecast initialization into individual hourly amounts first.
2. Keep the end time at `2024-07-02T00:00Z` and the threshold at `30`. Select **Calculate locally**. The window excludes midnight the previous day and includes midnight on the end date. The first 23 hours contribute 1 mm each and the last hour 7 mm. The sum is exactly 30 mm, so you should see **Threshold met**.
3. Select **Revise sample**, remove a row from the middle of the copy and calculate again. You should see **No score**. Reopen the copy, restore the original row and run again. Cancelling the edit leaves the previous result unchanged. A missing value and a measured zero mean different things.

## Test a 1 K improvement

Start a **New study**, return to **Local calculation**, choose **Paired MAE** and load the synthetic sample. Keep 4 pairs, a 6-hour interval, unit `K`, a threshold of `1` and an end time of `2024-07-02T00:00Z`. With these defaults the baseline MAE is 2 K and the candidate MAE is 1 K. The improvement just meets the threshold.

Change the last candidate prediction from `284` to `285.75`. If you already ran the calculation, choose **Revise sample** first. Alternatively, save the complete example below as a UTF-8 file named `pairs.csv` and select **Import file**. The first two columns hold the issue time and valid time in UTC. Each forecast has a 12-hour lead. Successive valid times are 6 hours apart.

```csv
issue_time,valid_time,unit,obs,baseline,candidate
2024-06-30T18:00Z,2024-07-01T06:00Z,K,280,282,281
2024-07-01T00:00Z,2024-07-01T12:00Z,K,281,283,282
2024-07-01T06:00Z,2024-07-01T18:00Z,K,282,284,283
2024-07-01T12:00Z,2024-07-02T00:00Z,K,283,285,285.75
```

Calculate again and compare the results. All errors in the table are in K.

| Metric | Baseline | Candidate |
|---|---:|---:|
| Individual absolute errors | 2, 2, 2, 2 | 1, 1, 1, 2.75 |
| MAE | 2 | 1.4375 |
| Root mean square error (RMSE) | 2 | 1.625 |

Subtract the candidate MAE from the baseline MAE. The reduction is **0.5625 K**, so the result is **Below threshold**. These four pairs describe a single lead time. They cannot establish performance in another region, season or weather event.

Select **Verify input** to check the header, times, units and last column. Use **Export result** to save `local-trial.md`. A scored record includes the parameters, row counts, sample SHA-256 digest, scores and decision. It omits the input rows and file name. Results can still be sensitive, so store the record within the same data boundary.

## Run where the data lives {#offline}

Fill in the paired settings above, then select **Export parameters**. You can save `local-trial-plan.json` even with an empty sample field. To work without the desktop app, save the following as a file with that name.

```json
{
  "version": 1,
  "method": "paired-mae",
  "endTime": "2024-07-02T00:00Z",
  "threshold": 1,
  "count": 4,
  "stepHours": 6,
  "unit": "K"
}
```

Place the plan and the [companion Python script](https://github.com/tripodxu/cloudspire/blob/6dc692b0a526564cd4df280d2dc36599158a3cbe/scripts/quality-gate/research/replay_local_trial.py) in the approved computing environment. Run these commands there using Python 3.9 or later. They need only the standard library. This example uses the synthetic file above and a new output file named `run-01.md`.

```bash
python3 -I -B replay_local_trial.py --diagnose local-trial-plan.json pairs.csv
python3 -I -B replay_local_trial.py --calculate local-trial-plan.json pairs.csv run-01.md
python3 -I -B replay_local_trial.py pairs.csv run-01.md
```

The first command checks only the inputs. It prints `{"status":"ready"}` on success. On rejection, it gives the first issue code and a line number when available, counting the header as line 1. For example, `unit` indicates inconsistent units, `lead` a forecast lead problem and `coverage` an incomplete window. Fix the issue and rerun the check. The second command writes the result. The third independently recalculates from the original bytes and checks the single JSON block in the record. All three run in the current environment without submitting a cluster job.

`verified` means that the result agrees with the record. The example's decision remains `not-met`. To check a desktop export, use `local-trial.md` in the third command and the exact file imported on the desktop. A change to line endings, byte order mark (BOM) or delimiter changes the digest. The script does not verify prose, authorship or scientific validity.

To compare absolute errors at each valid time, run `python3 -I -B replay_local_trial.py --figure pairs.csv run-01.md pairs.svg` in the same directory. The script recomputes and verifies the record before creating a new SVG. It never overwrites a file. The last pair shows error rising from 2 K to 2.75 K despite the lower mean error. With a rainfall sample and its matching record, the plot shows cumulative rainfall and the threshold. Keep the figure in the data environment because it includes time-specific derived values and SHA-256 digests of both input files.

## Check the evidence before expanding the study

In the same panel choose **New study → Compare sources**. To try the synthetic example, fill in one local source and a research question.

- Enter `12-hour paired temperature trial v1` in **Source 1 · Title and version**.
- In **Source 1 · Original text**, enter “Both forecasts are evaluated at the same four valid times with a 12-hour lead. Baseline MAE was 2 K and candidate MAE was 1.4375 K. For the last pair, absolute error rose from 2 K to 2.75 K.”
- Paste the following into **Research question**, keeping the last line separate.

```text
For a set of 12-hour temperature forecasts, how can I rule out apparent gains caused by different stations or missing periods? Give a minimal control, a counterexample and a stopping rule.
Local trial: MAE reduction ≥ 1 K; 4 pairs every 6 h; end 2024-07-02T00:00Z
```

Keep both model calls and tokens at zero. Select **Confirm and compare** and check that the citation leads back to the passage. If the button is disabled, check the question, source title and original text.

**Optional hypothesis generation** uses a model. First check that the selected model may receive the question, excerpts and related inferences. Keep the budget at zero if the material must stay within your environment.

1. If you are still viewing the previous results, choose **New study → Compare sources** and re-enter the question, source title and original text.
2. Under **Budget and permissions**, set **Max model calls** and **Total token limit** to positive integers, then choose a **Review strategy**. If you cannot edit the limits, check that a metered model is available for this session.
3. Select **Local material**, check both limits on the button, then click **Start**. Changing the budget or review strategy clears the selection. Online checks of private sources and sharing with the model require separate permissions.

If a candidate plan matches the declared settings, select **Review local draft**. Only parameters carry over. Add your own sample and explicitly start the calculation. If you edit the threshold, the report distinguishes the original hypothesis from this run. If no draft appears, use the local calculation form directly. When reviewing gaps, conflicting results or counterevidence, check that the citations refer to the same variable, forecast lead and region.

**Export cited record** includes the question and excerpts even with zero model budget. Review the content first. To share only calculation settings, use **Export parameters**.

## Format your own data

Use unquoted UTF-8 CSV or TSV with the example headers. Each sample must fit within both 4096 UTF-16 code units and 12 KiB. Include `Z` or a time zone offset. The end time must fall on an exact hour in UTC. Each valid time in the window must be unique. Use at most three decimal places and an absolute value no greater than 100000. Rainfall cannot be negative.

Choose 2 to 48 pairs at intervals of 1, 3, 6, 12 or 24 hours and a single integer lead from 0 to 720 hours. Observations and both forecasts must share one unit from `K`, `degC`, `mm`, `m/s`, `hPa` or `1`. Match stations, spatial coverage and valid times inside the data environment first. The script can only check what is expressed in the input table.
