---
title: Check a weather forecast against a target
nav_title: Forecast checks
description: Start weather research with one question, check forecast errors and citations, identify gaps, or recalculate offline on a local machine or cluster.
order: 6
---

# Check a weather forecast against a target

Is the new forecast more accurate? Ask in one sentence in the local desktop app. The agent can check the data, calculate errors and look for counterexamples. To try the calculations first, jump to the [exercise without a model](#practice).

## Start with a research question

Open a project in **Standard mode** in the local desktop app and turn on **Research Brainstorm** beside the chat box. When you see **Starts when you send**, enter a question or the location of your materials. **Research library**, **GitHub tracking** and **Brainstorm** connect to the same session automatically. Hover over the three icons at the top right to check their status. If one is **Unavailable**, you can keep using the others and select **Retry** beside the chat box.

**A local session can still use an external model.** Turning on the switch alone does not read papers, sync repositories or call a model. For on-device work, use the folder search below or include `local only` with the specified materials. If data must stay on Linux or an HPC cluster, [run the calculation where the data lives](#offline). Keep internal paths, station names and tool output out of chats with external models.

For a study design discussion, start with a question you can share publicly.

> How can I test whether forecasts underestimate extreme precipitation during tropical cyclones?

The agent can use the current model and permitted tools to find candidates, suggest competing explanations and design a test. To stop at the design, add “Propose the smallest useful comparison and a stopping rule. Wait before running it.” Expand **Research plan** to see proposed steps and returned results. To compare explanations, [open the research tree](./research-tree.md).

Moving between the original chat and its research views keeps the study active. Turning off **Research Brainstorm** or switching chats releases temporary access. Imported papers and saved subscriptions remain in the project.

## Ask the agent to search one folder {#folder-sources}

Replace `./Field Notes` with a folder in your project or an absolute local path. Specify one folder at a time and use straight double quotes around paths with spaces.

> Find papers and scripts about precipitation in "./Field Notes". List only.

Under **Folder resources**, check the relative paths, matched terms, entries scanned and items skipped. The search uses file and folder names, titles and keywords where available. It may inspect file headers, comments or PDF metadata. The files on the list are candidates. Papers with similar titles may use different precipitation windows.

Keep the list open and ask a follow-up in the same box.

- To inspect code, send “Read the scripts you found.” Look for the relative path and line number under **File excerpts**.
- To check a paper, send “Read the papers you found.” Use page and paragraph numbers to locate the extracted passages. You can also combine search and reading in one request, such as `Find and read papers about precipitation in "./Field Notes".`
- To limit the file types, send “Read only the precipitation papers you found, excluding scripts.” If the exclusions are unclear, specify a smaller folder or name the types to read.
- To narrow the list, send “List only the precipitation scripts you found.” Then send “Read them.” Later reads use that narrower list. An empty list stays empty on a repeated read. Send the folder and question again to broaden the search.

These folder operations run locally. They do not send paths or contents to a model or public index, or run scripts. Follow-ups use the files and versions from the current list. A targeted search only reads matching files on follow-up. If the file changed, its version is missing or access failed, send the folder and question again. To include another type of material, specify the new scope.

For an ordinary chat about the layout of a project, turn off **Research Brainstorm**, select a single folder with `@` and type “Describe this folder.” Ordinary chat may use an external model. For local discovery, specify the folder and file types as shown above.

| Scope | How to interpret the results |
| --- | --- |
| Search | The search goes up to four levels below the folder, checking up to 80 folders and 2,000 entries and keeping up to 256 candidates. It skips hidden folders, symbolic links and some generated directories. |
| List | The first four results are visible. Expand to see the rest of the selection. It can contain up to eight papers, four tables and datasets combined, and four each of code files, existing analyses and notes. |
| Scripts and text | The preview checks the first 32 KiB of each file and locates one line, showing up to about 320 characters. A **Partial preview** or a missed match leaves the rest of the file unchecked. |

If coverage is incomplete, narrow the search to a subfolder or refine the topic. To calculate errors, see [local table analysis](#local-tables).

## Inspect a local dataset

In **Standard mode** in the local desktop app, send one local data file path at a time. To try it, download xarray’s public [air_temperature.nc](https://github.com/pydata/xarray-data/blob/master/air_temperature.nc) sample to the root of your current project and send this request.

> Inspect ./air_temperature.nc for variables and the time range.

This read-only inspection stays on your device even with **Research Brainstorm** on. It makes no model calls and uploads neither the file nor its metadata. **Local dataset inventory** shows the format, dimensions, variables and any units recorded in the file. The reader checks the file header and supports classic NetCDF formats CDF-1 and CDF-2. It cannot list variables for CDF-5, HDF4, HDF5 (including HDF5-based NetCDF-4) or GRIB. A damaged file or a structure that exceeds inspection limits can also prevent an inventory.

Under **Time coordinate extrema**, you’ll see the earliest and latest timestamps found by reading the entire time axis. There may still be gaps, duplicate times or missing field values. **File-declared time range · unverified** comes only from file attributes. If the time axis is unclear, check the data documentation before comparing records.

## Analyze a local table in the same chat box {#local-tables}

In **Standard mode** in the local desktop app, you can list column names, inspect a small table, filter by quality code, compare two columns or check the change between two timestamps. These table operations run locally by default without calling a model. Research Brainstorm can stay off.

**Column names only.** Save `pairs.csv` from the [calculation exercise](#practice) in your current project’s root folder and send both lines together. You can substitute the path to your own local CSV or TSV file.

```text
Show only the column names, do not calculate
./pairs.csv
```

The example lists `issue_time`, `valid_time` and the other column names. Specify one file per request. Even for a large table, this reads only the first line and skips data rows and statistics. The UTF-8 header can be up to **12 KiB**, including any byte order mark (BOM) and excluding the line ending. Use at least two unique, nonempty column names. For this header-only request, standard double-quoted fields are supported on a single line.

Keep the inventory or header open and ask a follow-up in the same box. Replace `valid_time` with a field from the result.

> What units does this file declare for valid_time?

Matching fields appear first. Expand the list for the others. This follow-up uses the current inventory without reopening the file or calling the model. A CSV header lists names only, so it cannot confirm units, actual values or missing observations. Send the path again to refresh the inventory after the file changes.

1. **Inspect the entire small table.** Send the actual CSV or TSV file path by itself in a new message. Expand **Columns and missing values** for counts of present and missing values per column. A column shows a mean and range if at least one value is present and all present values are finite numbers.
2. **Compare two columns.** Keep the result open and follow up in the same box. Replace the names below with the actual column headings. You can omit the path in a follow-up or send the question and path on separate lines in the first message.

> Compare forecast against obs and report errors and correlation.

Check the subtraction order and number of paired rows first. Here the mean difference uses `forecast − obs`. If you omit the reference, the app subtracts the first column from the second in the order you named them. If you omit both names, it uses the header order. Mean difference, mean absolute error (MAE), root mean square error (RMSE) and correlation all use the same rows with values in both columns. Correlation displays as “—” for fewer than two pairs or a constant series.

- **Whole-table calculations.** Send up to four files at a time, each up to 12 KiB in total. Use unquoted UTF-8 CSV or TSV with unique column names and the same number of fields in every row as in the header. Each table is analyzed separately. Follow-ups reread the original paths. New paths replace the selection. Local PDFs can accompany these tables. Send GitHub links separately.
- **Missing data.** Blanks, `NA`, `N/A`, `null` and `NaN` count as missing. Numeric codes count as values by default. If the data documentation assigns `-999` to missing observations throughout the table, try “Missing code is -999, compare forecast and obs”. Retain genuine zeros. Check the inventory if the column names are ambiguous, either column contains text or no valid rows overlap.
- **Time and units.** Two-column comparisons pair values by row. Missing or duplicate entries in a recognized time key stop pairing. Check the stations, issue and valid times, date range and units yourself. Equal row counts can hide shifts. The app does not align rows or convert units automatically.

Follow up with `forecast − obs` in the same session. The agent rereads the files, checks their contents and retains the declared missing codes. Specify new codes to replace them, or type “clear missing codes”. Set the codes again after reselecting files, closing the results or switching sessions. If a file changes, reselect it and check the rules. Prepare the relevant sample first for subsets by year, station or value range and for column-specific codes.

### Compare two forecasts and export a report

Use one table with separate observation, baseline and candidate columns. Send the path and the question on separate lines. Replace the names with your actual headers. Use the quality filter only if the data documentation accepts code `01`.

> Keep only QC = 01, compare MAE and RMSE of candidate and baseline against obs and deliver a report

Both forecasts use rows that pass the quality filter and have all three values. Check the sample size and exclusions first. The three-column comparison subtracts the original decimal values. The displayed metrics are rounded, so check the reported ranking before declaring a tie. A few large errors affect RMSE more strongly, so MAE and RMSE can rank the forecasts differently. Asking for “error” defaults to mean squared error (MSE). Asking only for bias gives signed forecast minus observation differences. If removing one row changes the ranking, the result is sensitive to the sample. Data row 1 follows the header. Test independent events before generalizing.

Choose **Export Markdown** to save the report. The app rereads the file and checks its SHA-256 and the active session before exporting. Recalculate if the file changes. Review the file name, headers and filters before sharing the report.

### Filter by quality code before comparing

If the data documentation accepts both `01` and `G` in the `QC` column, follow up on the small table in the same box. Substitute your actual column names and accepted codes. The app has no default list of valid codes.

> compare obs and sim, keep only QC = 01 or G

Check the allowed codes and excluded row count first. The app distinguishes `01` from `1` and `G` from `g`. It counts rows with blank or unlisted flags as excluded. Column summaries and paired comparisons both check for missing values within the accepted rows.

If the app asks you to check the quality column and allowed codes, consult the header and documentation, then resend the full condition as above. Keep the result open to reuse the filter on the same table. Type “clear quality filter” to remove it.

### Check the change between two timestamps

Use a table with one recognizable time column, such as `time`. Include `Z` or an explicit UTC offset in both the table and your question. Send a separate message with your value column and exact start and end times.

> change in obs from 2022-03-01T00:00Z to 2022-03-01T09:00+08:00

Table timestamps must increase strictly in UTC. Use the UTC times and data row numbers to check the original records. Row numbers exclude the header. The result shows elapsed minutes and the end value minus the start value only when both endpoints are valid. If you see **Difference unavailable**, check for an unmatched time, a missing value or a row excluded by the quality filter. Correct any mistyped time and ask again. The app never substitutes a nearby record or interpolates.

Missing and excluded counts between the endpoints cover only rows present in the table. Two valid endpoints cannot establish continuous coverage, an accumulated total or a trend.

**Threshold trials.** To test a 24-hour rainfall threshold or a specific MAE reduction, use the required headers and criteria in the [local calculation exercise](#practice). Each sample also has a limit of 4,096 UTF-16 code units. Threshold trials cannot apply a quality filter or custom numeric missing codes directly. Prepare the sample according to the data documentation before reselecting the file.

### Check a paper alongside local measurements

When a folder contains PDFs and a small table, send its path and add “Using the papers and tables, propose a testable hypothesis” on a new line. This step checks the inventory, file details and table headers without calculating over rows. A paired hypothesis needs unambiguous observation and forecast columns.

Keep the result open and ask “Using the papers and tables, test the hypothesis”. The test reads the rows and papers and records the file versions. Follow the page and paragraph numbers to check related passages. Matching column names and a metric help locate a passage. Check the sample, units and time window before interpreting it. Repeat the check after changing sources.

Send the paths to your local PDF and CSV or TSV together, one per line. You can also use a labeled paper folder. The result shows table calculations first, followed by passages with page and paragraph numbers. Keep it open to ask about another column or change a filter. If a file changes, select the sources again.

Put a specific term in quotes to find it in the selected passages.

> Do the hourly totals use the paper’s "accumulation window"?

Matching excerpts appear first, with the match highlighted. Expand the other excerpts to read the context. The search covers only the extracted passages. Check the original paper if the phrase is missing.

The combined request stays local. Even with Research Brainstorm on, the paper overview makes no model calls. Matching numbers alone cannot establish independent support. Check the variable, units, observation window, spatial coverage and whether the paper used the same data. To use the selected model on approved public papers, start a separate request containing just those papers.

## Read the agent’s research results

**Go from a finding to its source.** When a result in the research plan has a book icon, select it to open **View evidence**. Switch between passages, observations, forecasts, program definitions and outputs as available. Use the digest under **Version read in this turn** to distinguish revisions. Row numbers start after the header and include filtered records. Small tables highlight selections that can be located precisely. An unhighlighted table does not imply every row was used.

Read the relevant material again if the original read is missing, has changed or was withdrawn. The viewer checks the current turn’s records without opening a newer file on disk. Under **Failed attempts**, check whether execution failed or a reproduction produced a different result before deciding what to change.

Expand **Research plan** and check the **Alternative explanation** and **Test** for each question. The initial steps describe the intended work. The receipt count covers research tool calls that returned without an error or stop, including a call that records a plan. To see what actually ran, open **Brainstorm** at the top right, inspect **Research path**, then check the samples and original records behind the results.

If you see **No confirmed plan received**, **Interrupted** or a tool error, check where work stopped. When verified material is available, you may see a **Partial research report** followed by the original error. A timeout, cancellation or unfinished step cannot count as a passed test. The session’s existing permissions still govern file access and commands.

- **Compare measurements** covers the variable, unit, vertical level, time zone, valid period and station or grid coverage. If grid cells have yet to be matched to stations, establish the matching method and the error from differences in spatial coverage before interpreting scores.
- **Compute statistics** works with a small, unquoted CSV or TSV with unique headers read in full during the current turn. For forecast errors, name the observations as the reference. Compare jointly valid sample counts with gaps in the original table and revisit the rows with the largest errors to see what the average hides.
- **Review evidence** pairs the original evidence with a separate cross-check. **Records checked** means the evidence and test records were checked against this turn’s objectives. The scientific conclusion still depends on data quality and study design. **Evidence incomplete** flags unresolved questions. **Revision needed** means the material or procedure needs correction. Try asking “What is missing, and which check would best distinguish the two explanations?”

The agent can revise just the flagged assessments. If only one quotation in a comparison needs correction, it can retain the located passage on the other side of the same objective. It then rechecks every objective and delivery record. A changed source requires a fresh read and a repeat of any affected analysis.

### Compare observations and forecasts in separate files

> Compare the two forecasts against observations and check the bibliography.
>
> ./forecast

Send the question and the folder in one message. For this on-device check, use UTF-8 CSV or TSV files up to 12 KiB each. Distinguish observations, candidate and baseline by file or column name. Each table needs a station or grid cell key, a measured value, `unit` and a `valid_time` with a time zone. Include `init_time`, `available_at` and `decision_time` in both forecasts. Keep leading zeros in station IDs. If availability is unknown, leave it unknown. Initialization does not establish availability. Later observations can verify a forecast.

To check a bibliography in the same step, include up to 32 records in `references.json`. Give each work a `title` and a `doi` or `arxiv` identifier. Use `file` for the TXT or Markdown source path relative to the index. Matching metadata establishes local consistency only. Check the text or figure before citing a finding. Omit the bibliography request to compare data alone.

Expand the source rows to check all three tables in observation order. If a file changes before delivery, the desktop withholds the affected result. Send the question again after replacing the material to check the new version.

If rankings disagree, ask for equal-cell and area-weighted results, the area column and coverage. Use explicitly supplied positive areas. Count each cell once, including at the 0°/360° longitude seam.

### Check whether one record drives the improvement

If a small table includes observations, a new forecast and a baseline, try this follow-up.

> Compare absolute errors on jointly valid rows. Does removing one row at a time change the sign of the mean squared error skill score? Identify the first original row that changes the conclusion.

The research tool recomputes both forecasts’ errors on the same records. It counts improvements, ties and regressions. The skill score is one minus the ratio of the new forecast’s mean squared error to the baseline’s. A positive score means the new forecast has lower mean squared error. A perfect baseline leaves the score undefined.

With at least two valid rows, the tool counts positive, negative, zero and undefined results after each single-row deletion. It compares sums of squared errors before rounding, so a very small difference may display as zero. Row numbers start at one after the header and include excluded rows. This sensitivity check covers raw records only. Daily or monthly aggregates and independent validation need separate checks.

### Verify the observation window

When looking for the first and last samples that meet a threshold in a single series, distinguish the sampling interval from the window each value covers. For example, totals for the previous six hours recorded every hour have overlapping windows. For interval data or timestamps without a time zone, place a separate, fully readable specification in the approved project. It should document the field’s window direction and duration or time zone. The first and last qualifying samples locate observations or windows. They cannot establish the exact start and end of an event.

When asking the agent to aggregate by day, month or year, use consecutive, complete Gregorian periods for each series. For hourly data, specify whether timestamps mark the start, end or instant of observation. Non-UTC timestamps also require a fixed offset for grouping. For interval data, coverage includes the start and excludes the end. For instantaneous data, it includes both the first and last observations. Day and month labels use UTC boundaries. Check the original records for duplicate times, gaps or partial periods at either end. Leave missing values unfilled. Annual averages of monthly means weight each month equally. Annual averages of daily values weight each day equally. Sum only non-overlapping amounts.

When checking individual readings, ask for the original field, UTC timestamp, data row and value. The agent can check up to 12 distinct instants per column at a time. A cited point must match all three of the field, instant and value in the calculation. Missing and excluded readings cannot supply values. Two fields in the same table share a source.

### Ask for a file

Include the deliverable in your question. For example, “Save the calculation as `verify.py`, read it back, then run it if permitted. Show the output and explain which claims it supports.” The agent handles the plan and the checks.

- **Revising a long program.** Ask the agent to keep the original, change only the faulty sections and save a separate copy. It can draft changes using text read in full during this turn. Ambiguous matches, overlapping edits or a newer version of the source require a fresh check. A draft is still in memory.
- **Saved and checked** means the agent read the full text back in a separate step and it matched the last write. Repeated reads of that version count once. An edit requires a new check.
- **Run** requires separate evidence. The agent can link completed output to a script it read in full when Bash or PowerShell invokes Python, Rscript, Julia, Node.js or Bun directly with the script’s absolute path. Pipelines, inline code and relative paths do not establish that link.
- **Trace a value** by asking, “What are the numerator and denominator? Show me the lines in the script and its output.” The agent can locate the same metric label in an output line and a unique passage in the script it ran. A passing threshold alone gives no exact count.
- **Independently checked** requires a second line of evidence. Start by checking the original observations, then look for another source. Renaming the same data or running two programs on it adds no independent samples. A matching path cannot rule out a change by another process before execution.

## Find papers for a research idea

To look up existing local materials, turn on **Research Brainstorm** and send “Local only: find papers and repositories about monsoon rainfall”. Expand **Source candidates** to see matches in the local library and followed repositories. To search the text of particular papers, send the paths to readable PDFs and the following question on separate lines in one message.

> Search offline for papers about “water balance” and “moisture transport” with contrary results.

Local search checks the text of the selected papers. Put each phrase in quotes. The results show the terms actually searched. Each search checks up to four phrases separately and verifies up to five passages per phrase against the selected versions. An empty result only describes this search. To rule out an explanation, run separate searches and compare the originals. Boolean operators are unsupported here. Send DOI or arXiv imports separately.

An explicit offline request keeps materials away from the model even with **Research Brainstorm** on. After a match in the text, the agent can explore the selection locally. It prioritizes direct references that uniquely identify another selected original.

To search public papers and repositories, send a separate question cleared for sharing. Leave out local paths, private data and internal project names.

> Find public papers and open-source repositories on monsoon precipitation uncertainty.

The regular research chat can send the question to the current model. When permitted, the agent extracts general topic terms for anonymous searches on Crossref or arXiv and GitHub. Open **Research plan → Source candidates** to see the search terms, indexes and status. The public results include up to five papers and five repositories. **No matching candidates** applies only to a completed search. Check the status and any retry time if the index is rate-limited or unreachable, the scope is unclear or access is restricted.

Titles, authors, years, index abstracts and repository descriptions help you choose what to inspect. **Use paper** or **Use repository** adds the link to the chat box so you can edit the question before sending it. Listing candidates does not download full texts or follow repositories. Before citing a result, check the paper or the relevant code version. Check whether the authors’ data and scripts share a source with the material you are testing.

## If you already have papers

To import known papers directly, send a PDF path or write `My papers are in "./papers". Compare the methods.` This direct paper import checks top-level PDFs. For a topic search across subfolders, use [folder search](#folder-sources). With **Research Brainstorm** on, the agent can propose hypotheses from selected excerpts, look for counterexamples and critique the proposals. Expand **Research record** to check original pages. With the switch off, send a PDF path alone to import the paper or add a comparison question to review excerpts by page.

Open **Research library** at the top right. Filter by folder or tag, or enable **Full text**. Choose **Read** or **Select and read** and use **Read in context** and **Check original page** to verify wording, units and scope. Select several papers and choose **Compare** to read excerpts side by side. Select **Open notes** to return to a passage from a linked citation. Sending only a DOI or arXiv ID selects a bibliographic record without downloading the full text. If you see **Metadata only**, provide a readable PDF before checking citations.

After selecting papers, click the selection count to check editions or remove items. With **Research Brainstorm** on, choose **Back to research** to finish browsing. To specify the sources for your next question, choose **Use selection in chat** and ask in the original chat box. Browsing, selecting papers or bringing a selection back to chat does not send full text to the model. If a file or version changes, check and select it again. Export records you need before changing sources.

Each research record for selected sources uses at most **two model calls** per round. The question, excerpts and proposals for review may go to the model shown in the interface. This cap applies only to that record. Regular agent work may need more model calls.

**Check formulas on the original page.** Embedded PDF fonts can cause a mathematical symbol to appear as a digit in extracted text. When Research Brainstorm spots certain suspect subscript patterns in the layout, it masks the fragment with `□` in the model excerpt and preserves the extracted text for review. This check skips OCR text and cannot recover the symbol. Zoom in on the original page to verify formulas, signs, subscripts, superscripts and units.

When the regular agent uses `ResearchStudy` to check a citation, it needs the complete original text in this turn. It matches the title and DOI, or the title, author and year, near the start of the paper and locates a unique verbatim passage. Search snippets and reference lists provide leads. Check statements in the abstract against the full text. **A match only locates a quote in the text that was read.** Check the publisher’s record separately to authenticate the publication and version. Read the surrounding text, methods and scope to decide whether the paper supports the conclusion.

In a planned study, the agent checks recognized bibliographic entries in the answer. If you see “unverified citation”, provide a readable original and ask for a short body quotation and a location you can check. For repeated phrases or numbers cut off by a quotation, the agent may get line and column hints for the text it read. These coordinates cannot establish journal page numbers. Copies of one paper cannot provide independent verification. If the study reaches its call limit, check which calculations and reviews finished before resuming.

### Check a figure or table from the conversation

Drag the PDF into the composer, paste its full path in quotes on the next line, or follow up on the current selection.

> Local only. Check the conditions, units and numbers in Table 2. Do the numbers match the discussion in the text?

- **Return to the page.** Under **Figures and tables**, select a heading, cell or text reference to see it highlighted in the original. Press Esc to return. Scanned pages, complex headers and incomplete content may have only a location.
- **Check grouped columns.** Ask for the printed table number. Expand **Excerpts near the table number** when available. Select a fragment to check stacked headings, groups and empty cells on the page. Excerpts preserve line order only. Confirm column assignments before quoting a number.
- **Check a possible difference.** If you see **Table and text values differ**, open the condition, the table value and the reading in the text. Check samples, denominators, time periods and rounding. Detection covers a subset of two-column tables with unambiguous references. Verify important values even when no difference is flagged.
- **Continue the study.** You can ask for another explanation and a testable hypothesis in the same question. Checking printed text alone does not require sharing images with a model.

To involve a model, specify the PDF and figure in a new exchange that allows sharing. Select **Ask the model to check the selection** and review the editions and file names. In **Chat with selection**, check the source count below the editor. Read the draft before sending it. The model receives the question only after you press Send. If your question contains a file path, type just the question in the new chat. Local-only requests have no share button.

For a selection opened from the main composer, leaving the chat or losing the connection ends sharing. When you see **Sharing ended**, copy any unsent question and choose **Back to original chat** to review and share the sources again. An unsent draft stays in the restricted tab. Ending access preserves the chat history and cannot retract content already shared with the model.

Ask explicitly to see the original figure if you need the legend, color scale or another visual detail. Review the proposed region before allowing the model to see it. Check the original page yourself if a figure is ambiguous, cannot be isolated or the model cannot receive images. A caption alone cannot establish what the image shows.

## Check recent changes to research software

Paste the repository’s main URL, for example [pydata/xarray](https://github.com/pydata/xarray), into the same chat box and ask “What changed recently?” With **Research Brainstorm** on, the agent adds the named repository to this project’s local watchlist by default and syncs public activity anonymously as needed.

To check the local cache, send `Local only https://github.com/pydata/xarray What changed recently?` With the switch on or off, this request only reads cached records for public repositories you already follow and have successfully synced. It neither adds subscriptions nor refreshes them. An unavailable cache or incomplete **Recent repository activity** cannot establish that the repository had no updates.

With the switch off and no “local only” instruction, the update question prompts you to confirm local tracking and stays offline. If network access is allowed, send “Follow and sync GitHub pydata/xarray” separately. You can also open **GitHub tracking → Add subscription** at the top right. In **Local only** mode, choose **Follow locally** or **Follow and refresh**.

- **Check the version.** Select a repository and open **Commit history**. The default **Local history** shows recorded relationships. Click a commit in the graph to see its full SHA, parents and merge relationships. Dashed lines lead to parents outside the current view. If connected and permitted to go online, switch to **Browse GitHub**. Check the matching source code and run results to determine whether a change affects your calculation.
- **Use a repository and papers together.** With **Research Brainstorm** on, choose **Use in chat** on a synced public GitHub.com repository, then bring back your paper selection. Check the repository name and paper count next to the chat box, then ask “Which version differences could change the paper’s time aggregation results? Propose a minimal comparison.” To change sources, remove the corresponding label before sending a new path or link.

- **Check the actual setting.** Try “Does this commit use the time window described in the paper? Compare the documentation and the configuration, with line numbers.” Ask for a new check after a commit changes. A configuration change can invalidate the setting while leaving the documentation intact. Check for throttling, missing files and incomplete history. Confirm the actual experimental setting against the run record.

## Exercise without a model {#practice}

The following exercises use synthetic samples to check a rainfall window and a forecast improvement. Both calculations run locally. Even if mean absolute error (MAE) falls, you still need to test whether it meets a preset improvement target of 1 K.

### Work directly with local files

For a UTF-8 rainfall table with hourly end times, send these two lines in the same box, replacing the second line with your actual file path. Local calculations work with Research Brainstorm off.

```text
Local trial, threshold 250 mm, end 2021-07-20T12:00Z
D:\Research\rainfall.csv
```

Use the header `end_time,amount_mm`. Send up to four files for the same window, one path per line. You can omit the end time if there is exactly one consecutive 24-hour window. When asked, supply the threshold or an end time with a time zone in the same box. The agent never guesses the threshold from a paper. The detailed form below lets you inspect individual rows.

### Choose where the data stays

1. In the **local desktop app**, select an active project session. On a fresh installation, choose **New project** next to **Projects**, select **Use existing folder**, pick an empty local practice directory in **Source folder**, then select **Create project**. There is no need to send a message.
2. Open **Brainstorm** at the top right. If **Research Brainstorm** is on, wait for the current turn to finish, then choose **History and advanced controls → Local calculation**. To practice independently with the main switch off, select the session under **Research session**, then choose **Enable for this session → Local calculation**.
3. Start with the synthetic samples below. Export any results you want to keep before closing the window or changing sessions, which clears the temporary preview.

- **Samples you may process on this device** can be typed or imported. The local service calculates the result without calling a model, the paper library or GitHub.
- **Samples restricted to Linux or an HPC cluster** can go straight to [Run where the data lives](#offline) without opening the desktop app. Share only approved settings. Keep samples, internal paths, site names, reports and figures within that environment.

### Check the time window with rainfall

1. Choose **24-hour rainfall** and **Use synthetic sample**. The header is `end_time,amount_mm`. Each row measures the rain in millimetres during the hour **ending at that timestamp**. Convert running accumulations since forecast initialization into individual hourly amounts first.
2. Keep the end time at `2024-07-02T00:00Z` and the threshold at `30`. Select **Calculate locally**. The window excludes midnight the previous day and includes midnight on the end date. The first 23 hours contribute 1 mm each and the last hour 7 mm. The sum is exactly 30 mm, so you should see **Threshold met**.
3. Select **Revise sample**, remove a row from the middle of the copy and calculate again. You should see **No score**. Reopen the copy, restore the original row and run again. Cancelling the edit leaves the previous result unchanged. A missing value and a measured zero mean different things.

### Test a 1 K improvement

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

### Verify gridded data and cluster receipts

Select the node that needs a rerun in the research tree and export its approved ticket. For aligned NetCDF fields, prepare a `.grid.json` manifest in the data environment using the grid verification guide bundled with `extreme-weather-diagnosis`. Identify the observation or reference field, baseline, estimate, valid time, variable, units and source of area weights. Check coordinates, cell boundaries, vertical levels and ensemble members. The skill includes scripts. The environment needs Python, NumPy, xarray and a suitable NetCDF reader.

For Slurm, check the budget and track the original job ID in the same shared ledger. If the status is unknown, check that job again to avoid submitting twice. Recompute within the data environment and import a verified receipt into its node only if the receipt may leave that environment. If the ticket expired or changed, recheck the sources and scope.

## Check the evidence before expanding the study

The following exercise is optional. Use it for explicit control over evidence and budget. For a normal study, leave Research Brainstorm on and continue in the chat box.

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

## Format samples for local calculation

Use unquoted UTF-8 CSV or TSV with the example headers. Each sample must fit within both 4096 UTF-16 code units and 12 KiB. Include `Z` or a time zone offset. The end time must fall on an exact hour in UTC. Each valid time in the window must be unique. Use at most three decimal places and an absolute value no greater than 100000. Rainfall cannot be negative.

Choose 2 to 48 pairs at intervals of 1, 3, 6, 12 or 24 hours and a single integer lead from 0 to 720 hours. Observations and both forecasts must share one unit from `K`, `degC`, `mm`, `m/s`, `hPa` or `1`. Match stations, spatial coverage and valid times inside the data environment first. The script can only check what is expressed in the input table.
