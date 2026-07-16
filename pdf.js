const { mdToPdf } = require('md-to-pdf');
const fs = require('fs');
const path = require('path');

const chromePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const reportCss = `
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    font-size: 13px;
    line-height: 1.45;
    color: #111827;
  }

  h1, h2, h3, h4, h5, h6 {
    font-family: Georgia, Cambria, "Times New Roman", Times, serif;
    color: #000000;
  }

  h1 {
    font-size: 25px;
    line-height: 1.2;
    margin: 0 0 8px;
    font-weight: 700;
  }

  h2 {
    font-size: 18px;
    line-height: 1.3;
    margin: 24px 0 10px;
    font-weight: 700;
  }

  h3 {
    font-size: 14px;
    line-height: 1.3;
    margin: 18px 0 6px;
    font-weight: 700;
  }

  p, ul, ol {
    margin: 0 0 9px;
  }

  li {
    margin: 0 0 4px;
  }

  hr {
    border: 0;
    border-top: 1.5px solid #111827;
    margin: 15px 0 20px 0;
  }

  table {
    width: 100%;
    border-collapse: collapse;
    margin: 15px 0 20px;
    font-size: 11px;
    page-break-inside: avoid;
  }

  th, td {
    border: none;
    border-bottom: 1px solid #e5e7eb;
    padding: 6px 8px;
    text-align: right;
    vertical-align: middle;
  }

  th {
    border-top: 1.5px solid #111827;
    border-bottom: 1.5px solid #111827;
    background: none;
    font-weight: 700;
    color: #111827;
  }

  tr:last-child td {
    border-bottom: 1.5px solid #111827;
  }

  th:first-child,
  td:first-child {
    text-align: left;
    font-weight: 600;
  }

  code {
    font-size: 0.95em;
  }
`;

async function convertMarkdownToPdf(source, outputPath) {
  const sourceName = source.path ? path.basename(source.path) : 'Markdown content';
  console.log(`Converting ${sourceName} to PDF...`);
  try {
    await mdToPdf(
      source,
      { 
        dest: outputPath,
        css: reportCss,
        launch_options: fs.existsSync(chromePath) ? { executablePath: chromePath } : undefined,
        pdf_options: {
          format: 'A4',
          margin: { top: '20mm', right: '20mm', bottom: '20mm', left: '20mm' },
          printBackground: true
        }
      }
    );
    return outputPath;
  } catch (error) {
    console.error('❌ Error creating PDF:', error.message);
    throw error;
  }
}

if (require.main === module) {
  const fileArg = process.argv[2];

  if (!fileArg) {
    console.error('Error: Please provide a markdown file to convert.');
    console.error('Usage: node pdf.js <filename.md>');
    process.exit(1);
  }

  const inputPath = path.resolve(fileArg);

  if (!fs.existsSync(inputPath)) {
    console.error(`Error: File not found -> ${inputPath}`);
    process.exit(1);
  }

  const outputPath = inputPath.replace(/\.md$/, '.pdf');

  convertMarkdownToPdf({ path: inputPath }, outputPath)
    .then((destPath) => {
      console.log(`✅ Success! PDF saved to ${path.basename(destPath)}`);
    })
    .catch(() => {
      process.exit(1);
    });
}

module.exports = {
  convertMarkdownToPdf,
  reportCss,
  chromePath
};
