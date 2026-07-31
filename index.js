require('dotenv').config();
const { Command } = require('commander');
const YahooFinance = require('yahoo-finance2').default;
const yahooFinance = new YahooFinance({ suppressNotices: ['yahooSurvey'] });
const OpenAI = require('openai');
const { XMLParser } = require('fast-xml-parser');
const fs = require('fs');
const path = require('path');
const { convertMarkdownToPdf } = require('./pdf');

const program = new Command();

const DEFAULT_MODEL = 'openai/gpt-5.6-luna-pro';
const DEFAULT_AUDIT_MODEL = 'openai/gpt-5.6-luna-pro';
const NA = 'N/A';

program
  .name('ai-analyst')
  .description('AI investment analyst CLI')
  .requiredOption('-t, --ticker <string>', 'Stock ticker to analyze (e.g., AAPL)')
  .option('-m, --model <string>', 'OpenRouter model for report compilation', DEFAULT_MODEL)
  .option('-a, --audit-model <string>', 'Lighter model for data auditing', DEFAULT_AUDIT_MODEL)
  .option('-d, --dry-run', 'Fetch and process data only, without making LLM calls')
  .parse(process.argv);

const options = program.opts();
const ticker = options.ticker.toUpperCase();
const model = options.model;
const auditModel = options.auditModel;
const dryRun = options.dryRun;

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

function asArray(value) {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

function safeJsonParse(text) {
  try {
    return JSON.parse(text);
  } catch (e) {
    const match = text.match(/```json\s*([\s\S]*?)\s*```/);
    if (match) {
      try {
        return JSON.parse(match[1]);
      } catch (inner) {
        // ignore
      }
    }
    throw new Error('Failed to parse JSON response from agent');
  }
}

function toNumber(value) {
  if (value === null || value === undefined || value === NA) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const parsed = Number(value.replace(/,/g, ''));
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (typeof value === 'object') {
    if ('raw' in value) return toNumber(value.raw);
    if ('value' in value) return toNumber(value.value);
  }
  return null;
}

function cleanText(value) {
  if (value === null || value === undefined) return NA;
  if (value instanceof Date) return value.toISOString().split('T')[0];
  if (typeof value === 'object') {
    if ('fmt' in value) return cleanText(value.fmt);
    if ('longFmt' in value) return cleanText(value.longFmt);
    if ('raw' in value) return cleanText(value.raw);
    if ('#text' in value) return cleanText(value['#text']);
  }
  return String(value)
    .replace(/<!\[CDATA\[|\]\]>/g, '')
    .replace(/\s+/g, ' ')
    .trim() || NA;
}

function normalizeKey(key) {
  return String(key).toLowerCase().replace(/[^a-z0-9]/g, '');
}

function getValue(record, aliases) {
  if (!record) return null;

  for (const alias of aliases) {
    if (Object.prototype.hasOwnProperty.call(record, alias)) {
      const value = toNumber(record[alias]);
      if (value !== null) return value;
    }
  }

  const normalizedAliases = new Set(aliases.map(normalizeKey));
  for (const [key, rawValue] of Object.entries(record)) {
    if (normalizedAliases.has(normalizeKey(key))) {
      const value = toNumber(rawValue);
      if (value !== null) return value;
    }
  }

  return null;
}


function formatMoney(value, currency = 'USD', decimals = null) {
  if (value === null || value === undefined) return NA;
  const abs = Math.abs(value);
  if (abs >= 1e12) return `${currency} ${(value / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${currency} ${(value / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${currency} ${(value / 1e6).toFixed(2)}M`;
  
  const fractionDigits = decimals !== null ? decimals : (abs < 100 ? 2 : 0);
  return `${currency} ${value.toLocaleString('en-US', { 
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits 
  })}`;
}

function formatPercent(value) {
  if (value === null || value === undefined) return NA;
  return `${(value * 100).toFixed(1)}%`;
}

function displayMetric(raw, formatter) {
  return {
    raw: raw === null || raw === undefined ? null : raw,
    display: raw === null || raw === undefined ? NA : formatter(raw)
  };
}

function calculateMargin(numerator, denominator) {
  if (numerator === null || numerator === undefined || !denominator) return null;
  return numerator / denominator;
}

function getPeriodName(record, isQuarterly) {
  const explicitYear = toNumber(record.fiscalYear || record.year);
  const dateValue = record.asOfDate || record.endDate || record.date || record.periodEndDate;
  if (!dateValue) {
    return explicitYear ? String(Math.trunc(explicitYear)) : NA;
  }

  const date = new Date(dateValue);
  if (Number.isNaN(date.getTime())) {
    return explicitYear ? String(Math.trunc(explicitYear)) : String(dateValue).slice(0, 4) || NA;
  }

  const year = date.getUTCFullYear();
  if (!isQuarterly) return String(year);

  const month = date.getUTCMonth();
  const quarter = Math.floor(month / 3) + 1;
  return `Q${quarter} ${year}`;
}

function extractPeriodMetrics(record, currency) {
  const revenue = getValue(record, ['TotalRevenue', 'totalRevenue', 'Revenue', 'revenue']);
  const grossProfit = getValue(record, ['GrossProfit', 'grossProfit']);
  const operatingProfit = getValue(record, ['OperatingIncome', 'OperatingIncomeLoss', 'operatingIncome']);
  const netIncome = getValue(record, ['NetIncome', 'NetIncomeCommonStockholders', 'netIncome']);
  const operatingCashFlow = getValue(record, ['OperatingCashFlow', 'CashFlowFromContinuingOperatingActivities', 'operatingCashFlow']);
  const reportedFcf = getValue(record, ['FreeCashFlow', 'freeCashFlow']);
  const stockBasedComp = getValue(record, ['StockBasedCompensation', 'StockBasedCompensationExpense', 'ShareBasedCompensation']);
  const capex = getValue(record, ['CapitalExpenditure', 'CapitalExpenditures', 'CapitalExpenditureReported', 'capex']);

  const freeCashFlow = reportedFcf !== null
    ? reportedFcf
    : operatingCashFlow !== null && capex !== null
      ? operatingCashFlow + capex
      : null;

  const ebitda = getValue(record, ['EBITDA', 'ebitda', 'NormalizedEBITDA']);
  const eps = getValue(record, ['DilutedEPS', 'dilutedEPS', 'DilutedEps', 'eps']);
  const depreciationAndAmortization = getValue(record, ['DepreciationAndAmortization', 'depreciationAndAmortization', 'DepreciationAmortizationDepletion', 'Depreciation']);

  let calculatedEbitda = ebitda;
  if (calculatedEbitda === null && operatingProfit !== null && depreciationAndAmortization !== null) {
    calculatedEbitda = operatingProfit + depreciationAndAmortization;
  }

  const adjustedFcf = (freeCashFlow !== null && stockBasedComp !== null) ? (freeCashFlow - stockBasedComp) : null;

  return {
    revenue: displayMetric(revenue, (value) => formatMoney(value, currency)),
    grossProfit: displayMetric(grossProfit, (value) => formatMoney(value, currency)),
    grossProfitMargin: displayMetric(calculateMargin(grossProfit, revenue), formatPercent),
    ebitda: displayMetric(calculatedEbitda, (value) => formatMoney(value, currency)),
    ebitdaMargin: displayMetric(calculateMargin(calculatedEbitda, revenue), formatPercent),
    operatingProfit: displayMetric(operatingProfit, (value) => formatMoney(value, currency)),
    operatingProfitMargin: displayMetric(calculateMargin(operatingProfit, revenue), formatPercent),
    netIncome: displayMetric(netIncome, (value) => formatMoney(value, currency)),
    netIncomeMargin: displayMetric(calculateMargin(netIncome, revenue), formatPercent),
    eps: displayMetric(eps, (value) => (value === null || value === undefined ? NA : `${currency} ${value.toFixed(2)}`)),
    freeCashFlow: displayMetric(freeCashFlow, (value) => formatMoney(value, currency)),
    capex: displayMetric(capex, (value) => formatMoney(value, currency)),
    stockBasedComp: displayMetric(stockBasedComp, (value) => formatMoney(value, currency)),
    adjustedFcf: displayMetric(adjustedFcf, (value) => formatMoney(value, currency))
  };
}

function deduplicateByPeriod(rows) {
  const byPeriod = new Map();
  for (const row of rows) {
    if (!byPeriod.has(row.period)) {
      byPeriod.set(row.period, { ...row });
    } else {
      const existing = byPeriod.get(row.period);
      for (const [key, val] of Object.entries(row)) {
        if (key === 'period' || key === 'asOfDate') continue;
        if (val && typeof val === 'object' && 'raw' in val && val.raw !== null) {
          if (!existing[key] || existing[key].raw === null) {
            existing[key] = val;
          }
        }
      }
    }
  }
  return Array.from(byPeriod.values());
}

function buildFinancialData(annualFundamentals, quarterlyFundamentals, currency, earningsChart) {
  const rawAnnualRows = asArray(annualFundamentals)
    .map((record) => {
      const period = getPeriodName(record, false);
      return { period, asOfDate: record.asOfDate || record.endDate || record.date || record.periodEndDate, ...extractPeriodMetrics(record, currency) };
    })
    .filter((row) => row.period !== NA)
    .sort((a, b) => a.period.localeCompare(b.period));

  const annualRows = deduplicateByPeriod(rawAnnualRows);

  const rawQuarterlyRows = asArray(quarterlyFundamentals)
    .map((record) => {
      const period = getPeriodName(record, true);
      return { period, asOfDate: record.asOfDate || record.endDate || record.date || record.periodEndDate, ...extractPeriodMetrics(record, currency) };
    })
    .filter((row) => row.period !== NA)
    .sort((a, b) => {
      const dateA = new Date(a.asOfDate);
      const dateB = new Date(b.asOfDate);
      if (isNaN(dateA)) return 1;
      if (isNaN(dateB)) return -1;
      return dateA - dateB;
    });

  const quarterlyRows = deduplicateByPeriod(rawQuarterlyRows);

  // Merge quoteSummary.earnings.financialsChart.quarterly if available (Point 1: fix missing quarterly data)
  if (earningsChart && earningsChart.financialsChart && earningsChart.financialsChart.quarterly) {
    for (const qRec of earningsChart.financialsChart.quarterly) {
      const match = qRec.date.match(/^(\d)Q(\d{4})$/);
      if (match) {
        const period = `Q${match[1]} ${match[2]}`;
        let existing = quarterlyRows.find(r => r.period === period);
        if (!existing) {
          existing = {
            period,
            asOfDate: qRec.periodEndDate ? new Date(qRec.periodEndDate * 1000).toISOString().split('T')[0] : NA,
            revenue: displayMetric(null, (v) => formatMoney(v, currency)),
            grossProfit: displayMetric(null, (v) => formatMoney(v, currency)),
            grossProfitMargin: displayMetric(null, formatPercent),
            ebitda: displayMetric(null, (v) => formatMoney(v, currency)),
            ebitdaMargin: displayMetric(null, formatPercent),
            operatingProfit: displayMetric(null, (v) => formatMoney(v, currency)),
            operatingProfitMargin: displayMetric(null, formatPercent),
            netIncome: displayMetric(null, (v) => formatMoney(v, currency)),
            netIncomeMargin: displayMetric(null, formatPercent),
            eps: displayMetric(null, (v) => NA),
            freeCashFlow: displayMetric(null, (v) => formatMoney(v, currency)),
            capex: displayMetric(null, (v) => formatMoney(v, currency)),
            stockBasedComp: displayMetric(null, (v) => formatMoney(v, currency)),
            adjustedFcf: displayMetric(null, (v) => formatMoney(v, currency))
          };
          quarterlyRows.push(existing);
        }
        
        if (existing.revenue.raw === null && qRec.revenue) {
          existing.revenue = displayMetric(qRec.revenue, (v) => formatMoney(v, currency));
        }
        if (existing.netIncome.raw === null && qRec.earnings) {
          existing.netIncome = displayMetric(qRec.earnings, (v) => formatMoney(v, currency));
        }
        if (existing.revenue.raw && existing.netIncome.raw) {
          existing.netIncomeMargin = displayMetric(existing.netIncome.raw / existing.revenue.raw, formatPercent);
        }
      }
    }
  }

  // Sort quarterly rows again after merging
  quarterlyRows.sort((a, b) => {
    const dateA = new Date(a.asOfDate);
    const dateB = new Date(b.asOfDate);
    if (isNaN(dateA)) return 1;
    if (isNaN(dateB)) return -1;
    return dateA - dateB;
  });

  // Slice first, then calculate YoY growth so the first visible row always shows null
  const slicedAnnual = annualRows.slice(-3);
  slicedAnnual.forEach((row, index) => {
    if (index > 0) {
      const prevRev = slicedAnnual[index - 1].revenue.raw;
      const currRev = row.revenue.raw;
      row.revenueGrowthYoY = displayMetric(
        currRev !== null && prevRev ? (currRev - prevRev) / prevRev : null,
        formatPercent
      );
    } else {
      row.revenueGrowthYoY = displayMetric(null, formatPercent);
    }
  });

  // Calculate YoY growth for quarterly rows using full history
  quarterlyRows.forEach((row) => {
    const match = row.period.match(/^Q(\d) (\d{4})$/);
    if (match) {
      const q = match[1];
      const y = parseInt(match[2], 10);
      const priorPeriod = `Q${q} ${y - 1}`;
      const priorRow = quarterlyRows.find(r => r.period === priorPeriod);
      if (priorRow && priorRow.revenue.raw && row.revenue.raw) {
        row.revenueGrowthYoY = displayMetric(
          (row.revenue.raw - priorRow.revenue.raw) / priorRow.revenue.raw,
          formatPercent
        );
      } else {
        row.revenueGrowthYoY = displayMetric(null, formatPercent);
      }
    } else {
      row.revenueGrowthYoY = displayMetric(null, formatPercent);
    }
  });

  return {
    unit: 'raw currency values with formatted display values',
    currency,
    annual: slicedAnnual,
    quarterly: quarterlyRows.slice(-2)
  };
}

function normalizeEarningsCalendar(calendarEvents, currency) {
  if (!calendarEvents) return {};
  const earnings = calendarEvents.earnings || {};
  return {
    earningsDate: asArray(earnings.earningsDate).map((date) => cleanText(date)),
    earningsAverage: displayMetric(toNumber(earnings.earningsAverage), (value) => value.toFixed(2)),
    earningsLow: displayMetric(toNumber(earnings.earningsLow), (value) => value.toFixed(2)),
    earningsHigh: displayMetric(toNumber(earnings.earningsHigh), (value) => value.toFixed(2)),
    revenueAverage: displayMetric(toNumber(earnings.revenueAverage), (value) => formatMoney(value, currency)),
    revenueLow: displayMetric(toNumber(earnings.revenueLow), (value) => formatMoney(value, currency)),
    revenueHigh: displayMetric(toNumber(earnings.revenueHigh), (value) => formatMoney(value, currency))
  };
}

function normalizeQuoteMetrics(quoteSummary, currency) {
  const price = quoteSummary.price || {};
  const summaryDetail = quoteSummary.summaryDetail || {};
  const financialData = quoteSummary.financialData || {};
  const statistics = quoteSummary.defaultKeyStatistics || {};

  const marketCapVal = toNumber(price.marketCap || summaryDetail.marketCap);
  const totalDebtVal = toNumber(financialData.totalDebt);
  const totalCashVal = toNumber(financialData.totalCash);
  const netDebtVal = (totalDebtVal !== null && totalCashVal !== null) ? (totalDebtVal - totalCashVal) : null;
  const computedEV = (marketCapVal !== null && netDebtVal !== null) ? (marketCapVal + netDebtVal) : toNumber(statistics.enterpriseValue);
  const sharesOutstanding = toNumber(statistics.sharesOutstanding ?? statistics.impliedSharesOutstanding);
  const dividendYield = toNumber(summaryDetail.dividendYield || summaryDetail.trailingAnnualDividendYield);

  // Ownership Details (Point 2)
  const heldPercentInsiders = toNumber(statistics.heldPercentInsiders);
  const heldPercentInstitutions = toNumber(statistics.heldPercentInstitutions);
  const floatShares = toNumber(statistics.floatShares);

  // 52-Week Range (Point 1)
  const fiftyTwoWeekLow = toNumber(summaryDetail.fiftyTwoWeekLow);
  const fiftyTwoWeekHigh = toNumber(summaryDetail.fiftyTwoWeekHigh);
  const fiftyTwoWeekRange = (fiftyTwoWeekLow !== null && fiftyTwoWeekHigh !== null)
    ? `${formatMoney(fiftyTwoWeekLow, currency, 2)} - ${formatMoney(fiftyTwoWeekHigh, currency, 2)}`
    : NA;

  // Consensus Target (Point 7)
  const targetHigh = toNumber(financialData.targetHighPrice);
  const targetLow = toNumber(financialData.targetLowPrice);
  const targetMean = toNumber(financialData.targetMeanPrice);
  const analystOpinions = toNumber(financialData.numberOfAnalystOpinions);
  const consensusTarget = (targetMean !== null)
    ? `${formatMoney(targetMean, currency, 2)} (Range: ${formatMoney(targetLow, currency, 2)} - ${formatMoney(targetHigh, currency, 2)} based on ${analystOpinions} analysts)`
    : NA;

  // Debt/Market Cap Ratio (Point 5)
  const netDebtToMarketCap = (netDebtVal !== null && marketCapVal) ? (netDebtVal / marketCapVal) : null;

  return {
    currentPrice: displayMetric(toNumber(financialData.currentPrice || price.regularMarketPrice), (value) => formatMoney(value, currency, 2)),
    sharesOutstanding: displayMetric(sharesOutstanding, (value) => {
      if (value >= 1e9) return `~${(value / 1e9).toFixed(3)} billion`;
      if (value >= 1e6) return `~${(value / 1e6).toFixed(3)} million`;
      return value.toLocaleString('en-US');
    }),
    marketCap: displayMetric(marketCapVal, (value) => formatMoney(value, currency)),
    totalDebt: displayMetric(totalDebtVal, (value) => formatMoney(value, currency)),
    totalCash: displayMetric(totalCashVal, (value) => formatMoney(value, currency)),
    netDebt: displayMetric(netDebtVal, (value) => formatMoney(value, currency)),
    enterpriseValue: displayMetric(computedEV, (value) => formatMoney(value, currency)),
    trailingPE: displayMetric(toNumber(summaryDetail.trailingPE), (value) => `~${value.toFixed(1)}x`),
    forwardPE: displayMetric(toNumber(summaryDetail.forwardPE), (value) => `~${value.toFixed(1)}x`),
    evToEbitda: displayMetric(toNumber(statistics.enterpriseToEbitda), (value) => `~${value.toFixed(1)}x`),
    evToSales: displayMetric(toNumber(statistics.enterpriseToRevenue), (value) => `~${value.toFixed(1)}x`),
    trailingDividendYield: displayMetric(dividendYield, formatPercent),
    grossMargin: displayMetric(toNumber(financialData.grossMargins), formatPercent),
    heldPercentInsiders: displayMetric(heldPercentInsiders, formatPercent),
    heldPercentInstitutions: displayMetric(heldPercentInstitutions, formatPercent),
    floatShares: displayMetric(floatShares, (value) => formatMoney(value, currency)),
    fiftyTwoWeekRange,
    consensusTarget,
    netDebtToMarketCap: displayMetric(netDebtToMarketCap, (v) => `${(v * 100).toFixed(1)}% (or ${v.toFixed(2)}x)`)
  };
}

function buildReportData({ ticker, model, quoteSummary, fundamentals, fundamentalsQuarterly, news, currentDate }) {
  const price = quoteSummary.price || {};
  const profile = quoteSummary.assetProfile || {};
  const currency = price.currency || quoteSummary.financialData?.financialCurrency || 'USD';
  const companyName = price.shortName || price.longName || profile.longName || ticker;
  const financialData = buildFinancialData(fundamentals, fundamentalsQuarterly, currency, quoteSummary.earnings);

  return {
    metadata: {
      reportDate: currentDate,
      ticker,
      companyName,
      model,
      currency,
      fiscalYearsCovered: financialData.annual.map((row) => row.period),
      dataSources: ['Yahoo Finance quoteSummary/fundamentalsTimeSeries', 'Google News RSS']
    },
    company: {
      name: companyName,
      sector: profile.sector || NA,
      industry: profile.industry || NA,
      country: profile.country || NA,
      website: profile.website || NA,
      employees: toNumber(profile.fullTimeEmployees),
      businessSummary: profile.longBusinessSummary || NA
    },
    quoteMetrics: normalizeQuoteMetrics(quoteSummary, currency),
    financialData,
    earningsCalendar: normalizeEarningsCalendar(quoteSummary.calendarEvents, currency),
    recentNews: news
  };
}

function normalizeNewsSource(source) {
  const sourceName = cleanText(source);
  return sourceName === NA ? NA : sourceName;
}

function parseNewsDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function isMaterialNewsItem(item, referenceDate = new Date()) {
  const title = cleanText(item.title).toLowerCase();
  const source = cleanText(item.source).toLowerCase();
  const publishedAt = parseNewsDate(item.publishedAt);
  const ageDays = publishedAt ? (referenceDate - publishedAt) / (1000 * 60 * 60 * 24) : 0;

  const lowSignalPatterns = [
    'acquires shares',
    'acquired shares',
    'boosts stake',
    'cuts stake',
    'sells shares',
    'stock prediction',
    'price prediction',
    'world record',
    'employee',
    'insider monkey',
    'marketbeat'
  ];
  const materialPatterns = [
    'earnings',
    'sales',
    'revenue',
    'guidance',
    'margin',
    'same-store',
    'same store',
    'comparable sales',
    'profit',
    'ceo',
    'cfo',
    'dividend',
    'buyback',
    'outlook',
    'forecast',
    'results',
    'shares fall',
    'shares rise',
    'stock falls',
    'stock rises'
  ];

  if (ageDays > 120) return false;
  if (lowSignalPatterns.some((pattern) => title.includes(pattern) || source.includes(pattern))) return false;
  return materialPatterns.some((pattern) => title.includes(pattern));
}

function decodeGoogleNewsUrl(url) {
  try {
    const parts = url.split('/articles/');
    if (!parts[1]) return url;
    const code = parts[1].split('?')[0];
    if (!code.startsWith('CBMi')) return url;
    const base64Str = code.substring(4);
    const decoded = Buffer.from(base64Str, 'base64').toString('binary');
    const urlStart = decoded.indexOf('http');
    if (urlStart === -1) return url;
    const rawUrl = decoded.substring(urlStart);
    const match = rawUrl.match(/^[a-zA-Z0-9$_.\+!*'\(\),;?&=\-/%#~]+/);
    return match ? match[0] : url;
  } catch (e) {
    return url;
  }
}

function extractSourceFromTitle(title) {
  const parts = title.split(' - ');
  if (parts.length > 1) {
    return parts.pop().trim();
  }
  return NA;
}

async function fetchGoogleNews(query) {
  try {
    const res = await fetch(`https://news.google.com/rss/search?q=${encodeURIComponent(query)}`);
    if (!res.ok) return [];
    const text = await res.text();
    const parser = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: '',
      trimValues: true
    });
    const parsed = parser.parse(text);
    const rssItems = asArray(parsed?.rss?.channel?.item);
    const items = rssItems.map((item) => {
      const title = cleanText(item.title);
      let source = normalizeNewsSource(item.source);
      if (source === NA) {
        source = extractSourceFromTitle(title);
      }
      let cleanTitle = title;
      if (source !== NA && title.endsWith(' - ' + source)) {
        cleanTitle = title.substring(0, title.length - (source.length + 3)).trim();
      }
      return {
        title: cleanTitle,
        source: source,
        publishedAt: cleanText(item.pubDate),
        link: cleanText(item.link)
      };
    });
    const materialItems = items.filter((item) => isMaterialNewsItem(item));
    return (materialItems.length ? materialItems : items.slice(0, 3)).slice(0, 5);
  } catch (e) {
    return [];
  }
}

function getCleanCompanyName(companyName, ticker) {
  if (!companyName || companyName === NA) return ticker;
  return companyName
    .replace(/-(?:W|B|SW|S)$/i, '')
    .replace(/\b(Inc|Corp|Corporation|Ltd|Limited|Group|S\.A\.|PLC|Co|Holdings)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim() || ticker;
}

async function fetchBingNews(query) {
  try {
    const cleanQuery = String(query).replace(/["']/g, ' ').replace(/\s+/g, ' ').trim();
    const url = `https://www.bing.com/news/search?q=${encodeURIComponent(cleanQuery)}&format=rss`;
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
      },
      signal: AbortSignal.timeout(8000)
    });
    if (!res.ok) return [];
    const xml = await res.text();
    const items = [];
    const itemMatches = xml.match(/<item>[\s\S]*?<\/item>/gi) || [];
    for (const itemXml of itemMatches) {
      const titleMatch = itemXml.match(/<title>([\s\S]*?)<\/title>/i);
      const urlMatch = itemXml.match(/url=(https%3a%2f%2f[^&"<]+)/i) || itemXml.match(/<link>(https?:\/\/[^<]+)<\/link>/i);
      if (urlMatch) {
        let rawUrl = urlMatch[1] || urlMatch[0];
        if (rawUrl.startsWith('https%3a') || rawUrl.startsWith('http%3a')) {
          rawUrl = decodeURIComponent(rawUrl);
        }
        rawUrl = rawUrl.replace(/<\/?link>/g, '');
        if (rawUrl.startsWith('http') && !rawUrl.includes('bing.com')) {
          try {
            const hostname = new URL(rawUrl).hostname.replace(/^www\./, '');
            const title = titleMatch ? cleanText(titleMatch[1]) : cleanQuery;
            items.push({
              title,
              source: hostname,
              publishedAt: NA,
              link: rawUrl
            });
          } catch (e) {}
        }
      }
    }
    return items.slice(0, 8);
  } catch (e) {
    return [];
  }
}

async function fetchDirectWebNews(query) {
  try {
    const cleanQuery = String(query).replace(/["']/g, ' ').replace(/\s+/g, ' ').trim();
    const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(cleanQuery)}`;
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
      },
      signal: AbortSignal.timeout(8000)
    });
    if (!res.ok) return [];
    const html = await res.text();
    const results = [];
    const matches = html.match(/<a class="result__url"[^>]*href="([^"]+)"[\s\S]*?<\/a>/g) || [];
    for (const match of matches) {
      const hrefMatch = match.match(/href="([^"]+)"/);
      if (hrefMatch) {
        let rawUrl = hrefMatch[1];
        if (rawUrl.includes("uddg=")) {
          try {
            const u = new URL("https://html.duckduckgo.com" + rawUrl);
            rawUrl = u.searchParams.get("uddg") || rawUrl;
          } catch(e) {}
        }
        if (rawUrl.startsWith("http") && !rawUrl.includes("duckduckgo")) {
          try {
            const hostname = new URL(rawUrl).hostname.replace(/^www\./, '');
            const titleMatch = match.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
            results.push({
              title: titleMatch || cleanQuery,
              source: hostname,
              publishedAt: NA,
              link: rawUrl
            });
          } catch(e) {}
        }
      }
    }
    return results.slice(0, 5);
  } catch (e) {
    return [];
  }
}

async function fetchArticleText(url, maxChars = 3000) {
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko)',
        'Accept': 'text/html'
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(10000)
    });
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('text/html')) return null;
    const html = await res.text();
    const text = html
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<nav[\s\S]*?<\/nav>/gi, '')
      .replace(/<footer[\s\S]*?<\/footer>/gi, '')
      .replace(/<header[\s\S]*?<\/header>/gi, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#\d+;/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    return text.length > 100 ? text.slice(0, maxChars) : null;
  } catch (e) {
    return null;
  }
}

function buildNewsQuery(ticker, companyName) {
  const cleanName = getCleanCompanyName(companyName, ticker);
  const cleanTicker = ticker.split('.')[0];
  return `${cleanName} ${cleanTicker} earnings sales revenue margin`;
}

function buildPrompt(reportData) {
  const supplementaryBlock = (reportData.supplementaryArticles && reportData.supplementaryArticles.length > 0)
    ? `\n\nSupplementary article extracts (use these for segment detail, adjusted metrics, constant-currency growth, and other specifics not available in structured data — cite the source when using):\n${reportData.supplementaryArticles.map((a, i) => `--- Article ${i + 1}: "${a.title}" (${a.source}) ---\n${a.text}`).join('\n\n')}`
    : '';

  return `You are an expert equity research analyst. Write a polished, institutional-grade investment report in Markdown format for a professional investor. Your report must match the style, structure, and tone of a top-tier institutional equity note.

Evidence rules:
- Use the structured data as the source of truth for financial figures, valuation multiples, earnings dates, ownership statistics, and news.
- Use the supplementary article extracts (if provided) to find segment breakdowns, adjusted metrics, constant-currency growth rates, management commentary, and other details not available in structured data. Cite the source when you use information from articles.
- You may use general business knowledge to discuss the industry, competitors, business model, risks, and likely drivers.
- Do not invent financial statement values. If a financial value is null, missing, or shown as "${NA}", write "${NA}" only in the table; do not dwell on it unless it affects the thesis.
- Separate sourced facts from analyst judgment naturally.
- Discuss only material news. Cite material news inline as (Source, Date) where applicable. Put links in a short "News Sources" list at the end of the Latest News section. If the source name is "N/A" or not provided, write "News Report" or use the domain name of the link as the source in the inline citation; never leave the source empty or write "( , Date)".
- Price target rationale should be scenario-based or range-based and clearly framed as your analytical estimate.
- Balance sheet ratios should be calculated carefully: Net debt divided by Market Cap (e.g. for USD 2.33B Net Debt and USD 48.55B Market Cap, it is ~0.05x or ~4.8%, NOT 0.5x).

Tone & Language Rules (STRICT):
- Write strictly in the voice of a top-tier institutional equity research analyst.
- NEVER use meta-language, internal pipeline jargon, or break the fourth wall. Prohibited phrases include: "in the structured data", "provided in the structured data", "according to the dataset", "the prompt", "the audit flagged", "in the provided data", etc.
- If a metric, segment breakdown, or quantified long-term target is unavailable, phrase it naturally as an industry analyst (e.g., "Management has not publicly disclosed quantified multi-year guidance...", "Detailed quarterly segment metrics remain unguided...", "Specific regional figures are not separately broken out..."). Never blame the dataset or prompt.

Required report structure:
1. Title: "# ${reportData.metadata.companyName} (${reportData.metadata.ticker}) — Investment Analysis"
2. Header Metadata block right below the title (formatted exactly as plain text lines with bold prefixes, followed by a markdown divider '---'):
   **Date:** ${reportData.metadata.reportDate}
   **Recommendation:** [Specify LONG, SHORT, or NEUTRAL] (initiate a moderate, staged position)
   **Reference price:** [Use current price from quoteMetrics]
   **52-week range:** [Use fiftyTwoWeekRange from quoteMetrics]
   ---
3. "1. Executive Summary"
   Provide a high-level summary of the thesis, business description, recent margin trends, key catalysts, valuation, and risks.
4. "2. Company Overview"
   Provide details about the company's headquarters, history, ownership profile (including insider ownership %, institutional ownership %, and free float from quoteMetrics if available), segment descriptions (by region, brand/product line, channel, and category as applicable to this specific company), and stores/market share.
5. "3. Industry Backdrop"
   Provide industry context, competitive landscape, premium vs value segments, growth rates/trends, disruptive threats, and management's growth outlook.
6. "4. Financial Analysis"
   - "4.1 Recent Trend"
     Construct a single clean markdown table comparing key metrics. Put metrics as rows and periods as columns.
     The columns MUST be exactly: Metric | [Fiscal Year 1] | [Fiscal Year 2] | [Fiscal Year 3] | [Quarter 1] | [Quarter 2] (based on the provided annual and quarterly data in \`financialData\`).
     Use the structured annual and quarterly data in \`financialData\` as the primary source of truth. Build and populate the table exactly with the provided values.
     Include metrics exactly as:
     - Net sales
     - Net sales growth (YoY)
     - Gross profit
     - Gross profit margin
     - EBITDA
     - EBITDA margin
     - EBIT (Operating profit)
     - EBIT margin
     - Net income
     - Diluted EPS
     - Free cash flow
     - Capital expenditures (CapEx)
     - Stock-based compensation (SBC)
     - Adjusted free cash flow (FCF - SBC)
     Write a thorough discussion below the table analyzing revenue trends, margin dynamics, and sequential recovery or deterioration.
   - "4.2 Segment Detail"
     Discuss segment breakdowns as relevant to the company (e.g., by geography, product line, business unit, channel mix, customer type). Use supplementary article data when available.
   - "4.3 Balance Sheet and Capital Allocation"
     Discuss net debt, liquidity, dividends proposed/paid, buybacks, and overall capital allocation discipline.
7. "5. Valuation"
   - "5.1 Current Multiples"
     Construct a table with columns "Metric | Value". Include: Share price, Shares outstanding, Market capitalization, Net debt, Enterprise value, Trailing P/E, EV / EBITDA, EV / Net sales, Price / Free cash flow, Trailing dividend yield. (Do NOT include Gross Margin in this table).
   - "5.2 Context: Analyst Targets and Comparables"
     Discuss sell-side consensus targets (using consensusTarget from quoteMetrics), independent fair value estimates, and relevant comparable company or transaction multiples.
   - "5.3 A Simple Sanity-Check Framework"
     Discuss Bear, Base, and Bull case scenarios with net income margin, sales growth, and P/E multiple assumptions, describing the resulting valuation asymmetry and implied share price ranges.
8. "6. Catalysts"
   List numbered key catalysts specific to this company (e.g., new product launches, margin recovery, capital returns, regulatory changes, market expansion) with solid bulleted detail.
9. "7. Key Risks"
   List numbered key risks specific to this company (e.g., tariffs, competitive threats, macro headwinds, execution risk, currency exposure, debt refinancing) with solid detail.
10. "8. Recommendation"
    Provide clear, actionable investment advice, detailing the entry strategy, position sizing, and specific triggers/milestones to monitor.
11. "9. Notes on Sources and Data Quality"
    Document data sources, data limitations, and any warnings regarding conflicting data fields.

Style rules:
- Match the tone and density of a professional institutional equity note: analytical paragraphs, clear numbering, and concise sentences.
- Avoid generic filler, boilerplate, and process language.
- Do not output raw JSON.

Structured data:
\`\`\`json
${JSON.stringify({ ...reportData, supplementaryArticles: undefined }, null, 2)}
\`\`\`${supplementaryBlock}

Generate ONLY the Markdown report without surrounding dialogue.`;
}

async function main() {
  console.log(`\nFetching financial data for ${ticker}...`);
  try {
    const threeYearsAgo = new Date(new Date().setFullYear(new Date().getFullYear() - 4)).toISOString().split('T')[0];
    const [quoteSummary, fundamentals, fundamentalsQuarterly] = await Promise.all([
      yahooFinance.quoteSummary(ticker, {
        modules: [
          'price',
          'summaryDetail',
          'assetProfile',
          'financialData',
          'defaultKeyStatistics',
          'calendarEvents',
          'earnings'
        ]
      }),
      yahooFinance.fundamentalsTimeSeries(ticker, {
        period1: threeYearsAgo,
        type: 'annual',
        module: 'all'
      }).catch(() => []), // Fallback to empty array if fails
      yahooFinance.fundamentalsTimeSeries(ticker, {
        period1: threeYearsAgo,
        type: 'quarterly',
        module: 'all'
      }).catch(() => []) // Fallback to empty array if fails
    ]);

    if (!quoteSummary || !quoteSummary.assetProfile) {
        console.error(`Could not fetch data for ticker: ${ticker}`);
        process.exit(1);
    }

    const companyName = quoteSummary.price?.shortName || quoteSummary.price?.longName || quoteSummary.assetProfile?.longBusinessSummary?.split(' ')[0] || ticker;
    console.log(`Fetching latest news for ${ticker}...`);
    let news = await fetchGoogleNews(buildNewsQuery(ticker, companyName));
    if (news.length === 0) {
      news = await fetchGoogleNews(companyName);
    }

    console.log(`Successfully fetched data for ${companyName}. Starting agentic compilation...`);

    const currentDate = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
    const reportData = buildReportData({ ticker, model, quoteSummary, fundamentals, fundamentalsQuarterly, news, currentDate });

    // --- Phase 1: Audit Data ---
    let auditResult = { missingMetrics: [], searchQueries: [buildNewsQuery(ticker, companyName), `${ticker} ${companyName} earnings sales revenue`] };
    if (!dryRun) {
      console.log(`🔍 [Phase 1/4] Auditing data for missing metrics and segment gaps...`);
      const auditPrompt = `You are a Data Audit Agent. Inspect the structured company data for ${ticker} below. Your task is to identify any gaps in the metrics required for a complete institutional-grade report matching the target template (e.g. segment breakdowns by region/brand/channel, missing quarterly margins, or specific capital allocation values).
Generate up to 3 targeted search query strings to look up this missing information on the web. 

IMPORTANT: Queries must be very short and simple (2-4 keywords maximum, e.g., "DPZ segment revenue", "Domino same store sales", "DPZ share buyback") to ensure search engines return results. Do not write full sentences or long detailed queries.

Structured Data:
${JSON.stringify({ company: reportData.company, quoteMetrics: reportData.quoteMetrics, financialData: reportData.financialData }, null, 2)}

Output your result in JSON format only:
{
  "missingMetrics": ["list of identified missing metrics or gaps"],
  "searchQueries": ["targeted query 1", "targeted query 2", "targeted query 3"]
}`;

      try {
        const auditCompletion = await openai.chat.completions.create({
          model: auditModel,
          temperature: 0,
          messages: [
            { role: 'system', content: 'You are a professional financial data auditor. Output pure JSON only.' },
            { role: 'user', content: auditPrompt }
          ],
          provider: {
            order: ["OpenAI"],
            allow_fallbacks: false
          }
        });
        auditResult = safeJsonParse(auditCompletion.choices[0].message.content);
        auditResult.missingMetrics = asArray(auditResult.missingMetrics);
        auditResult.searchQueries = asArray(auditResult.searchQueries);
        console.log(`   - Gaps identified: ${auditResult.missingMetrics.join(', ') || 'None'}`);
      } catch (e) {
        console.log(`   - Audit warning: could not parse audit JSON. Proceeding with standard queries.`);
        auditResult.searchQueries = [buildNewsQuery(ticker, companyName)];
      }
    } else {
      console.log(`🧪 [DRY RUN] Skipping LLM Audit phase. Using default search queries.`);
    }

    // --- Phase 2: Harvest Supplementary Data ---
    console.log(`🌾 [Phase 2/4] Harvesting supplementary data and scraping articles...`);
    let supplementaryNews = [];
    const cleanName = getCleanCompanyName(companyName, ticker);
    const cleanTicker = ticker.split('.')[0];

    for (const rawQuery of auditResult.searchQueries.slice(0, 3)) {
      const query = String(rawQuery).replace(/^"+|"+$/g, '').replace(/""/g, '"').trim();
      console.log(`   - Searching: "${query}"`);
      const googleResults = await fetchGoogleNews(query);
      supplementaryNews.push(...googleResults);
      const bingResults = await fetchBingNews(query);
      supplementaryNews.push(...bingResults);
    }

    // Always harvest direct Bing news links for company/ticker to guarantee un-wrapped publisher URLs
    const tickerBingResults = await fetchBingNews(`${cleanName} ${cleanTicker} earnings sales revenue`);
    supplementaryNews.push(...tickerBingResults);

    // Deduplicate harvested news
    const uniqueNews = [];
    const seenTitles = new Set();
    const seenLinks = new Set();
    for (const item of [...supplementaryNews, ...news]) {
      const normalizedTitle = item.title.toLowerCase().trim();
      const normalizedLink = item.link.toLowerCase().trim();
      if (!seenTitles.has(normalizedTitle) && !seenLinks.has(normalizedLink)) {
        seenTitles.add(normalizedTitle);
        seenLinks.add(normalizedLink);
        uniqueNews.push(item);
      }
    }

    // Decode news URLs to real websites for display
    reportData.recentNews = uniqueNews.slice(0, 8).map(item => ({
      ...item,
      link: decodeGoogleNewsUrl(item.link)
    }));

    // Scrape full article text from candidate links (prioritize direct publisher URLs over google wrappers)
    console.log(`   - Scraping full article text from top results...`);
    const candidateLinks = uniqueNews.filter(item => item.link && item.link !== NA && !item.link.includes('news.google.com'));

    const scrapedArticles = [];
    for (const item of candidateLinks) {
      if (scrapedArticles.length >= 3) break;
      const text = await fetchArticleText(item.link);
      if (text) {
        scrapedArticles.push({ title: item.title, source: item.source, text });
        console.log(`     ✓ Scraped: "${item.title.slice(0, 60)}..." (${item.source})`);
      }
    }

    reportData.supplementaryArticles = scrapedArticles;
    console.log(`   - ${scrapedArticles.length} article(s) scraped successfully.`);

    // Data sufficiency check
    if (scrapedArticles.length === 0 && auditResult.missingMetrics.length > 0) {
      console.log(`   ⚠️  Warning: Audit flagged ${auditResult.missingMetrics.length} gap(s) but no articles were scraped.`);
      console.log(`      The report may rely on the model's pre-trained knowledge for: ${auditResult.missingMetrics.slice(0, 3).join(', ')}`);
    }

    if (dryRun) {
      console.log(`\n🧪 [DRY RUN] Completed harvesting & scraping without LLM calls.`);
      console.log(`   - Total articles scraped: ${scrapedArticles.length}`);
      scrapedArticles.forEach((a, i) => console.log(`     [${i + 1}] "${a.title}" (${a.source}) - ${a.text.length} chars`));
      process.exit(0);
    }

    // --- Phase 3: Compile Draft ---
    console.log(`✍️ [Phase 3/4] Compiling initial report draft...`);
    const prompt = buildPrompt(reportData);
    const draftCompletion = await openai.chat.completions.create({
      model: model,
      temperature: 0.4,
      messages: [
        { role: 'system', content: 'You are a professional, highly analytical financial advisor and investment analyst.' },
        { role: 'user', content: prompt }
      ],
      provider: {
        order: ["OpenAI"],
        allow_fallbacks: false
      }
    });
    const draftContent = draftCompletion.choices[0].message.content
      .replace(/^\s*```(?:markdown|md)?\s*\n?/, '')
      .replace(/\n?\s*```\s*$/, '');

    // --- Phase 4: Validate and Refine (Cost-Optimized Review + Revision) ---
    console.log(`🔬 [Phase 4/4] Reviewing report formatting, tables, and rules...`);
    const validationReviewPrompt = `You are a Senior Editor and Compliance Officer. Review the drafted investment report for ${ticker} against the structured data source and verification rules.

Verification Rules:
1. Ensure the title is formatted exactly as: "# ${reportData.company.name} (${ticker}) — Investment Analysis"
2. Check that the metadata block (Date, Recommendation, Reference Price, 52-week range) is present as plain text lines with bold prefixes (no tables, no "Prepared for" row) and matches the structured data. Verify that the current price shown in this metadata matches the multiples table value (e.g. both showing the exact price with 2 decimals).
3. Verify that the table in section "4.1 Recent Trend" uses Metrics as rows and Periods as columns. Make sure there are no missing metrics (Net sales, gross margin, EBITDA, EBIT, FCF, EPS, etc.).
4. Verify that the multiples table in section "5.1 Current Multiples" is fully populated with EV, P/E, EV/EBITDA, EV/Sales, Price/FCF, and dividend yield. (Ensure Gross Margin is NOT in this table).
5. Verify all 9 numbered sections (1. Executive Summary through 9. Notes on Sources and Data Quality) are present.
6. Check that ratios are mathematically correct: Net debt divided by Market Cap (e.g. for USD 2.33B Net Debt and USD 48.55B Market Cap, it is ~0.05x or ~4.8%, NOT 0.5x).
7. Check that all inline news citations have a valid source name inside the parentheses, e.g. (Tech Times, May 27, 2026), NOT empty sources like (, May 26, 2026).
8. Check that the report does NOT contain meta-language or references to internal data pipelines (e.g., "in the structured data", "provided in the structured data", "the prompt", "according to the dataset"). If any are present, flag them for rewriting into natural institutional analyst language.

Output your review in JSON format only:
{
  "issues_found": <number of issues found>,
  "severity": "none|minor|major",
  "explanationOfGaps": "short description of any formatting or content issues"
}`;

    const reviewCompletion = await openai.chat.completions.create({
      model: model,
      temperature: 0,
      messages: [
        { role: 'system', content: 'You are an elite financial editor. Output JSON only.' },
        { role: 'user', content: validationReviewPrompt },
        { role: 'user', content: `Structured Source Data:\n${JSON.stringify({ quoteMetrics: reportData.quoteMetrics, financialData: reportData.financialData }, null, 2)}` },
        { role: 'user', content: `Drafted Report:\n${draftContent}` }
      ],
      provider: {
        order: ["OpenAI"],
        allow_fallbacks: false
      }
    });

    let reviewResult = { issues_found: 0, severity: 'none', explanationOfGaps: '' };
    try {
      reviewResult = safeJsonParse(reviewCompletion.choices[0].message.content);
      console.log(`   - Review: found ${reviewResult.issues_found} issue(s) (severity: ${reviewResult.severity})`);
      if (reviewResult.explanationOfGaps) {
        console.log(`     Details: ${reviewResult.explanationOfGaps}`);
      }
    } catch (e) {
      console.log(`   - Review parsing warning: could not parse review JSON. Proceeding to safe rewrite.`);
      reviewResult.severity = 'minor';
    }

    let finalReportContent = draftContent;

    if (reviewResult.severity !== 'none') {
      console.log(`✍️  Revising report to correct identified issues...`);
      const revisionPrompt = `You are a Senior Editor. Rewrite the drafted investment report for ${ticker} to fix the issues identified during review:
"${reviewResult.explanationOfGaps}"

Follow these rules:
1. Keep the exact content of all other sections.
2. Correct the identified tables, title, or metadata formatting to be 100% compliant.
3. Eliminate all meta-phrases referring to "structured data", "provided in the structured data", "the dataset", or internal pipeline terminology. Replace them with professional equity research prose.
4. Output the final corrected Markdown report directly. Do NOT add any code block markers or conversational text.

Structured Source Data:
${JSON.stringify({ quoteMetrics: reportData.quoteMetrics, financialData: reportData.financialData }, null, 2)}

Drafted Report:
${draftContent}`;

      const revisionCompletion = await openai.chat.completions.create({
        model: model,
        temperature: 0,
        messages: [
          { role: 'system', content: 'You are an elite financial editor. Return the final Markdown report text directly.' },
          { role: 'user', content: revisionPrompt }
        ],
        provider: {
          order: ["OpenAI"],
          allow_fallbacks: false
        }
      });

      finalReportContent = revisionCompletion.choices[0].message.content
        .replace(/^\s*```(?:markdown|md)?\s*\n?/, '')
        .replace(/\n?\s*```\s*$/, '');
    } else {
      console.log(`   - No revision needed. Using initial draft.`);
    }

    // Save and compile PDF
    const dateStr = new Date().toISOString().split('T')[0];
    const reportsDir = path.join(__dirname, 'reports');
    if (!fs.existsSync(reportsDir)) {
      fs.mkdirSync(reportsDir, { recursive: true });
    }

    const pdfPath = path.join(reportsDir, `${ticker}_analysis_${dateStr}.pdf`);
    await convertMarkdownToPdf({ content: finalReportContent }, pdfPath);
    console.log(`\n✅ Success! PDF saved to reports/${path.basename(pdfPath)}`);

  } catch (error) {
    console.error(`\n❌ Error occurred: ${error.message}`);
    process.exit(1);
  }
}

main();
