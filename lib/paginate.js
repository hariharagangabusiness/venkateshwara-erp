// ?page / ?page_size for list endpoints. An out-of-range page is clamped (e.g. after the last row of the last page is deleted).
function pageOf(query, total) {
  const page_size = Math.min(Math.max(parseInt(query.page_size, 10) || 50, 1), 200);
  const pages = Math.max(1, Math.ceil(total / page_size));
  const page = Math.min(Math.max(parseInt(query.page, 10) || 1, 1), pages);
  return { page, page_size, offset: (page - 1) * page_size };
}
module.exports = { pageOf };
