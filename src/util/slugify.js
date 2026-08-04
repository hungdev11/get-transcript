function slugify(title) {
  if (!title || typeof title !== 'string') return 'untitled';

  const slug = title
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '') // bỏ dấu
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')    // bỏ ký tự đặc biệt
    .trim()
    .replace(/\s+/g, '-')             // space -> dash
    .replace(/-+/g, '-')              // gộp dash
    .replace(/^-+|-+$/g, '');         // cắt dash đầu/cuối

  const result = slug || 'untitled';
  return result.length > 100 ? result.slice(0, 100) : result;
}

module.exports = { slugify };
