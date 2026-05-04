require('dotenv').config();
const { Command } = require('commander');
const YahooFinance = require('yahoo-finance2').default;
const yahooFinance = new YahooFinance({ suppressNotices: ['yahooSurvey'] });
const OpenAI = require('openai');
const fs = require('fs');

const program = new Command();

program
  .name('ai-analyst')
  .description('AI investment analyst CLI')
  .requiredOption('-t, --ticker <string>', 'Stock ticker to analyze (e.g., AAPL)')
  .option('-m, --model <string>', 'OpenRouter model to use', 'x-ai/grok-4.3')
  .parse(process.argv);

const options = program.opts();
const ticker = options.ticker.toUpperCase();
const model = options.model;

if (!process.env.OPENROUTER_API_KEY) {
  console.error('Error: OPENROUTER_API_KEY environment variable is not set. Please create a .env file and set it.');
  process.exit(1);
}

// Initialize OpenAI client pointing to OpenRouter
const openai = new OpenAI({
  baseURL: "https://openrouter.ai/api/v1",
  apiKey: process.env.OPENROUTER_API_KEY,
  defaultHeaders: {
    "HTTP-Referer": "http://localhost", 
    "X-Title": "AI Investment Analyst CLI",
  }
});

async function fetchGoogleNews(query) {
  try {
    const res = await fetch(`https://news.google.com/rss/search?q=${encodeURIComponent(query)}+stock+news`);
    const text = await res.text();
    const items = [...text.matchAll(/<item>[\s\S]*?<title>(.*?)<\/title>[\s\S]*?<link>(.*?)<\/link>[\s\S]*?<\/item>/g)].map(m => ({title: m[1], link: m[2]}));
    return items.slice(0, 5);
  } catch (e) {
    return [];
  }
}

async function main() {
  console.log(`\nFetching financial data for ${ticker}...`);
  try {
    const threeYearsAgo = new Date(new Date().setFullYear(new Date().getFullYear() - 4)).toISOString().split('T')[0];
    const [quoteSummary, fundamentals] = await Promise.all([
      yahooFinance.quoteSummary(ticker, {
        modules: [
          'price',
          'summaryDetail',
          'assetProfile',
          'financialData',
          'defaultKeyStatistics',
          'calendarEvents'
        ]
      }),
      yahooFinance.fundamentalsTimeSeries(ticker, {
        period1: threeYearsAgo,
        type: 'annual',
        module: 'all'
      }).catch(() => []) // Fallback to empty array if fails
    ]);

    if (!quoteSummary || !quoteSummary.assetProfile) {
        console.error(`Could not fetch data for ticker: ${ticker}`);
        process.exit(1);
    }

    const companyName = quoteSummary.price?.shortName || quoteSummary.price?.longName || quoteSummary.assetProfile?.longBusinessSummary?.split(' ')[0] || ticker;
    console.log(`Fetching latest news for ${ticker}...`);
    let news = await fetchGoogleNews(ticker);
    if (news.length === 0) {
      news = await fetchGoogleNews(companyName);
    }

    console.log(`Successfully fetched data for ${companyName}. Generating report using ${model}...`);

    const currentDate = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });

    const prompt = `You are an expert AI investment analyst. I am providing you with the latest financial data and recent news for the stock ticker ${ticker} (${companyName}). 
    
Please write a comprehensive investment report in Markdown format. 

**CRITICAL: You MUST include the following date prominently at the very top of the report: ${currentDate}**

Your report must include:
1. **Company Overview**: A summary of the business, products, and industry.
2. **Latest News**: A dedicated section summarizing the recent news provided below and its potential impact on the stock.
3. **Economics & Competitive Landscape**: Analysis of their business model, economic moats, and major competitors.
4. **Financial Data & Multiples**: A summary and analysis of their key financial metrics, ratios, and valuation multiples. 
   **CRITICAL: You MUST include a Financial Table for the last 3 years with the following exact metrics (estimate or extract from the provided data as best as possible).**
   **IMPORTANT: Present the columns in ascending chronological order from left to right (e.g., Year-2, Year-1, Current Year). DO NOT use descending order.**
   - Revenue
   - Revenue Growth YoY
   - Gross Profit
   - Gross Profit Margin
   - Operating Profit
   - Operating Profit Margin
   - Net Income
   - Net Income Margin
   - FCF (Free Cash Flow)
   - Stock Based Comp
   - Capex
5. **Earnings Calendar**: Include upcoming or recent earnings dates and revenue estimates, based on the calendar data provided.
6. **Investment Recommendation**: Your final verdict (Buy, Sell, or Hold) along with a justified price target.

Here is the raw data from Yahoo Finance:
\`\`\`json
${JSON.stringify({
    marketCap: quoteSummary.price?.marketCap || quoteSummary.summaryDetail?.marketCap || 'N/A',
    profile: quoteSummary.assetProfile,
    financialData: quoteSummary.financialData,
    statistics: quoteSummary.defaultKeyStatistics,
    fundamentals: fundamentals.slice(-3), // last 3 years of financial statements
    calendar: quoteSummary.calendarEvents,
    recentNews: news.map(n => ({ title: n.title, publisher: n.publisher, link: n.link }))
}, null, 2)}
\`\`\`

Generate ONLY the Markdown report without any surrounding dialogue. Make it look professional, well-structured, and easy to read.`;

    const completion = await openai.chat.completions.create({
      model: model,
      messages: [
        { role: 'system', content: 'You are a professional, highly analytical financial advisor and investment analyst.' },
        { role: 'user', content: prompt }
      ]
    });

    const reportContent = completion.choices[0].message.content;
    
    const dateStr = new Date().toISOString().split('T')[0];
    const filename = `${ticker}_analysis_${dateStr}.md`;

    fs.writeFileSync(filename, reportContent);
    console.log(`\n✅ Success! Report saved to ${filename}`);

  } catch (error) {
    console.error(`\n❌ Error occurred: ${error.message}`);
    process.exit(1);
  }
}

main();
