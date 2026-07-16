# AI Investment Analyst CLI

A command-line AI financial analyst that pulls real-time data from Yahoo Finance, scrapes supplementary news articles, and uses a multi-phase agentic pipeline to generate institutional-grade PDF investment reports via OpenRouter.

## Features

- **Agentic 4-Phase Pipeline:** Data audit → supplementary harvest → report compilation → validation with retry — each phase uses purpose-tuned model settings.
- **Dual-Model Architecture:** Uses a lightweight model (`minimax/minimax-m3`) for the data audit phase and a heavyweight model (`openai/gpt-5.6-luna-pro`) for report compilation and validation. Both are configurable.
- **Annual + Quarterly Fundamentals:** Fetches up to 4 years of annual and quarterly financial time-series from Yahoo Finance, deduplicates and merges statement types, and computes derived metrics (Net Debt, Enterprise Value, EV/EBITDA, etc.).
- **Scraped Article Mining:** Decodes Google News RSS redirect URLs in Node.js and scrapes the full text of the top 3 news articles in parallel. Extracts segment breakdowns, adjusted metrics, constant-currency growth rates, and management commentary.
- **Data Sufficiency Checks:** Warns when the audit identifies gaps but no supplementary articles could be scraped, so you know when the report relies on the model's pre-trained knowledge.
- **Cost-Optimized Validation:** Phase 4 performs a lightweight JSON-based review first. If the draft matches the target rules, it compiles the PDF directly without making the model rewrite the report — saving up to 80% in output token and reasoning costs.
- **Cost-Free Dry-Run Mode:** Verify yfinance fetching, date mapping, currency formatting, and news search queries for any stock exchange without calling the LLM and burning API tokens.
- **PDF-Only Output:** Reports are generated directly as professionally styled A4 PDFs in the `reports/` folder with serif headings, booktabs-style tables, and clean dividers.

---

## Prerequisites

- **Node.js** (v18+ required)
- An **OpenRouter API Key** ([openrouter.ai](https://openrouter.ai/))

## Installation

1. Clone or download this repository.
2. Install dependencies:

```bash
npm install
```

3. Create a `.env` file in the root directory:

```env
OPENROUTER_API_KEY=your_openrouter_api_key_here
```

---

## Usage

### Generating an Investment Report

```bash
node index.js --ticker AAPL
```

The pipeline will run through 4 phases and save a PDF to `reports/AAPL_analysis_YYYY-MM-DD.pdf`:

```
🔍 [Phase 1/4] Auditing data for missing metrics and segment gaps...
🌾 [Phase 2/4] Harvesting supplementary data and scraping articles...
✍️ [Phase 3/4] Compiling initial report draft...
🔬 [Phase 4/4] Reviewing report formatting, tables, and rules...
✅ Success! PDF saved to reports/AAPL_analysis_2026-07-16.pdf
```

### Cost-Free Dry Run (Testing Data Processing)

Test the data pipeline, currency symbols, quarterly mergers, and news article titles without making any LLM calls or spending money on API tokens:

```bash
node index.js --ticker 1810.HK --dry-run
```

This outputs the parsed JSON payload exactly as it would be formatted and sent to the LLM.

### CLI Options

| Flag | Description | Default |
|------|-------------|---------|
| `-t, --ticker <string>` | **(Required)** Stock ticker to analyze | — |
| `-m, --model <string>` | OpenRouter model for report compilation & validation | `openai/gpt-5.6-luna-pro` |
| `-a, --audit-model <string>` | Lighter model for data auditing (Phase 1) | `minimax/minimax-m3` |
| `-d, --dry-run` | Fetch and process data only, without making LLM calls | — |

### Examples

```bash
# Use defaults
node index.js --ticker TSLA

# Override the main model
node index.js --ticker MSFT --model anthropic/claude-sonnet-4

# Override both models
node index.js --ticker NVDA -m anthropic/claude-sonnet-4 -a google/gemini-2.5-flash
```

---

## Report Structure

Generated reports follow an institutional equity note format:

1. **Executive Summary** — Thesis, margin trends, catalysts, valuation, risks
2. **Company Overview** — History, ownership, segments, market share
3. **Industry Backdrop** — Competitive landscape, growth trends, disruptive threats
4. **Financial Analysis** — Multi-period financial table (annual + quarterly), segment detail, balance sheet
5. **Valuation** — Current multiples table, analyst targets, bear/base/bull scenarios
6. **Catalysts** — Company-specific growth drivers
7. **Key Risks** — Tariffs, competition, macro, execution, currency, debt
8. **Recommendation** — Entry strategy, position sizing, triggers
9. **Notes on Sources and Data Quality** — Data provenance and limitations

---

## Architecture

### Agentic Pipeline

```
Yahoo Finance ─┐
               ├─→ Phase 1: Audit (minimax-m3) ─→ Phase 2: Harvest + Scrape
Google News ───┘                                         │
                                                         ▼
                                    Phase 3: Compile Draft (gpt-5.6-luna-pro)
                                                         │
                                                         ▼
                                    Phase 4: Validate & Refine (gpt-5.6-luna-pro)
                                            │ (JSON Review)
                                            ├───gaps found───→ [Revision Pass]
                                            │                       │
                                            └───no gaps / revised ──┴─→ PDF
```

### Files

- **`index.js`** — Main execution engine: CLI parsing, Yahoo Finance integration, Google News RSS, article URL decoding and scraping, agentic LLM pipeline, and PDF generation.
- **`pdf.js`** — Standalone PDF utility using `md-to-pdf`. Contains the report stylesheet (serif headings, booktabs tables, clean dividers). Importable as a module or usable from the command line.

### Dependencies

`commander`, `dotenv`, `fast-xml-parser`, `md-to-pdf`, `openai` (OpenRouter client), `yahoo-finance2`
