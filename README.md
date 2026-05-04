# AI Investment Analyst CLI

A powerful, command-line AI financial analyst that automatically pulls real-time financial data, fundamental metrics, earnings calendars, and the latest news for any stock ticker, and generates a comprehensive, professional investment report using large language models via OpenRouter.

## Features

- **Automated Data Pipeline:** Integrates with Yahoo Finance (`yahoo-finance2`) to pull live company profiles, historical financial statements (Income Statement, Balance Sheet, Cash Flow), and earnings calendar events.
- **Real-Time News:** Automatically searches and integrates the latest targeted news using Google News RSS.
- **AI-Powered Analysis:** Generates a complete investment recommendation in Markdown format, covering economics, competitive landscape, financial multiples, and a comprehensive 3-year fundamental financial table.
- **Model Flexibility:** Defaulted to `x-ai/grok-4.3`, but easily switchable to any model available on OpenRouter (e.g., Claude 3.5 Sonnet, GPT-4o, Gemini 1.5 Pro).
- **PDF Export:** Includes a handy script to convert your generated Markdown reports into clean, perfectly formatted A4 PDFs.

---

## Prerequisites

- **Node.js** (v18+ recommended)
- An **OpenRouter API Key** (You can get one at [openrouter.ai](https://openrouter.ai/))

## Installation

1. Clone or download this repository.
2. Install the required dependencies:

```bash
npm install
```

3. Create a `.env` file in the root directory and add your OpenRouter API key:

```env
OPENROUTER_API_KEY=your_openrouter_api_key_here
```

---

## Usage

### 1. Generating an Investment Report

Run the `index.js` script and provide the stock ticker you want to analyze using the `-t` or `--ticker` flag:

```bash
node index.js --ticker AAPL
```

You can optionally specify a different AI model using the `-m` or `--model` flag:

```bash
node index.js --ticker TSLA --model anthropic/claude-3.5-sonnet
```

The script will fetch the data, process the prompt, and output a comprehensive Markdown file in your current directory (e.g., `AAPL_analysis_YYYY-MM-DD.md`).

### 2. Exporting to PDF

Once you are satisfied with the generated Markdown report, you can easily convert it into a professionally formatted PDF using the `pdf.js` script:

```bash
node pdf.js AAPL_analysis_2026-05-04.md
```

This will instantly generate `AAPL_analysis_2026-05-04.pdf` with proper margins and styling.

---

## Technical Architecture

- **`index.js`**: The main execution engine. Parses CLI arguments using `commander`, handles API calls to Yahoo Finance and Google News, structures the rigorous LLM prompt, and interfaces with the OpenRouter SDK.
- **`pdf.js`**: A standalone utility script utilizing `md-to-pdf` (and Puppeteer) to cleanly render Markdown files into PDFs.
- **Dependencies**: `commander`, `dotenv`, `md-to-pdf`, `openai` (used as the OpenRouter client), and `yahoo-finance2`.
