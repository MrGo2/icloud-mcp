const { z } = require('zod');
const { listOutput, listResult } = require('./schemas');

const offsetInput = z.number().int().nonnegative().optional()
  .describe('Items to skip. Start with offset 0 for paging metadata, then use nextOffset with the same filters.');

function pageOutput(label) {
  return {
    ...listOutput(label),
    offset: z.number().int().optional(),
    totalAvailable: z.number().int().optional().describe('Matches in the reported scope, before paging'),
    hasMore: z.boolean().optional(),
    nextOffset: z.number().int().optional()
  };
}

// Preserve total as the number of items on this page (the existing MCP contract).
function pageResult(items, offset, page) {
  const result = listResult(items);
  if (!page) return result;
  result.offset = offset;
  if (Number.isSafeInteger(page.total)) result.totalAvailable = page.total;
  const next = offset + items.length;
  result.hasMore = page.hasMore ?? (next < page.total);
  if (result.hasMore) {
    if (!items.length) throw new Error('Empty page with more results. Retry the search.');
    result.nextOffset = next;
  }
  return result;
}

function pageText(result) {
  if (result.offset === undefined) return '';
  const count = result.totalAvailable === undefined ? '' : ', ' + result.totalAvailable + ' matches in scope';
  const next = result.hasMore ? 'Next offset: ' + result.nextOffset : 'End of results';
  return '\n\nOffset ' + result.offset + count + '. ' + next + '.';
}
module.exports = { offsetInput, pageOutput, pageResult, pageText };
