export function splitCourseTitle(title: string): { zh: string; en: string } {
  const split = title.search(/[A-Za-z]/);
  return split < 0
    ? { zh: title.trim(), en: '' }
    : { zh: title.slice(0, split).trim(), en: title.slice(split).trim() };
}
