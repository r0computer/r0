// Production check that a PDF is read in the browser (nothing is sent; uses no live request).
import { chromium } from './_browser.mjs';
const b = await chromium.launch(); const p = await b.newPage();
const logs = []; p.on('console', (m) => logs.push(m.type() + ': ' + m.text().slice(0, 200)));
await p.goto('https://app.r0.computer/');
await p.getByText('Skip intro').click(); await p.getByText(/Start without a lock|Device key only/).first().click();
await p.locator('.badge').filter({ hasText: /Verified|Partly|Demo/ }).waitFor({ timeout: 60000 });
const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 144]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj 4 0 obj<</Length 44>>stream\nBT /F1 18 Tf 20 100 Td (Hello PDF test) Tj ET\nendstream endobj 5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
await p.locator('input[type=file]').setInputFiles({ name: 't.pdf', mimeType: 'application/pdf', buffer: pdf });
await p.locator('.doc-chip, .toast, .error').first().waitFor({ timeout: 30000 }).catch(() => {});
console.log(JSON.stringify({ chip: await p.locator('.doc-chip').innerText().catch(() => 'none'), toast: await p.locator('.toast').innerText().catch(() => ''), logs: logs.filter((l) => /worker|module|MIME|error/i.test(l)) }, null, 1));
await b.close();
