# Connecting Own Flow to Claude (MCP): what the research says and what was built

26 December 2026.

## Findings

| Finding | Source | What Own Flow does |
|---|---|---|
| Build a few tools for real tasks, not one per database query. Search instead of listing everything. | [Anthropic: writing tools for agents](https://www.anthropic.com/engineering/writing-tools-for-agents) | Two tools: `search` and `read` |
| Limit answers with paging, ranges and filters, and say how to get the rest. Claude Code cuts tool answers at 25,000 tokens by default. | same, and [Claude Code MCP docs](https://code.claude.com/docs/en/mcp) | Excerpts of about 300 characters, 8 results a page, at most 12,000 characters of transcript at a time |
| Avoid long technical ids; Claude mixes them up. | Anthropic | Refs such as `m-3f2a91bc` |
| Errors should say what to do next. | Anthropic | "Try other words", "Refs come from search", … |
| Claude Code loads only tool names and server instructions at the start, so the instructions decide whether Claude thinks of the server. They are cut at 4,096 characters (2,048 before v2.1.296). | Claude Code docs | Instructions under 2,048 characters that name the typical questions |
| Tool results are untrusted. A meeting holds other people's words. | [MCP specification, tools](https://modelcontextprotocol.io/specification/latest/server/tools) | Read-only database connection, no write tools, results labelled as material |
| Keyword or meaning search? Results are mixed: keyword search wins on exact terms, meaning search on paraphrases, and nobody has measured agents on meeting transcripts. | [sqlite-agent-memory-bench](https://github.com/trileminh94/sqlite-agent-memory-bench), [hybrid search at a finer grain](https://kevinjztan.medium.com/hybrid-search-won-my-last-benchmark-at-a-finer-grain-it-lost-by-33-c46fd9f832ce) | Keyword search (SQLite FTS5, BM25). Claude tries synonyms itself. Measured below |
| Test with real questions and a real model. | Anthropic | `pnpm eval` |

## Measured

A made-up archive (`app/evals/archive.ts`): 15 meetings, 604 dictations, about 129,000 tokens. Ten questions, including a paraphrase, a Russian meeting, a question with no answer and a planted fake instruction.

| Model | Right | Tokens read per question, average |
|---|---|---|
| Sonnet | 10 of 10 | 1,583 |
| Opus | 10 of 10 | 1,722 |

In the first Sonnet run the checker marked one correct answer wrong; the check was fixed. Weak spot: a meeting in another language without notes can cost about 7,000 tokens, because Claude pages through the transcript. The set is small and was written by the same hand as the server, so treat it as a smoke test, not proof.

## Not done, on purpose

- **Meaning search (embeddings).** Worth adding if real questions fail because the words differ. The eval is there to show whether it helps.
- **claude.ai on the web and phone.** They only reach servers on the internet, which would put the whole archive online.
- **Writing from Claude**, such as editing notes. Other people's words end up in the same conversation, so read-only is the safe start.
