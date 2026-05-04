const { mdToPdf } = require('md-to-pdf');
const fs = require('fs');
const path = require('path');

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

async function convert() {
  console.log(`Converting ${path.basename(inputPath)} to PDF...`);
  try {
    await mdToPdf(
      { path: inputPath },
      { 
        dest: outputPath,
        pdf_options: {
          format: 'A4',
          margin: { top: '20mm', right: '20mm', bottom: '20mm', left: '20mm' },
          printBackground: true
        }
      }
    );
    console.log(`✅ Success! PDF saved to ${path.basename(outputPath)}`);
  } catch (error) {
    console.error('❌ Error creating PDF:', error.message);
    process.exit(1);
  }
}

convert();
