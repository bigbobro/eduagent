import { describe, expect, it } from 'vitest';
import { allCourses } from '@/data/courses';
import { splitCourseTitle } from './course-title';

describe('splitCourseTitle', () => {
  it.each(allCourses)('preserves both parts of $title', ({ title }) => {
    const parts = title.match(/^(.+?)\s+([A-Za-z].+)$/);
    expect(parts).not.toBeNull();
    expect(splitCourseTitle(title)).toEqual({ zh: parts?.[1], en: parts?.[2] });
  });

  it.each([
    { title: '动物Animals', zh: '动物', en: 'Animals' },
    { title: '  童话与魔法\t Fairytale & Magic  ', zh: '童话与魔法', en: 'Fairytale & Magic' },
    { title: '  动物  ', zh: '动物', en: '' },
    { title: '  Farm Animals  ', zh: '', en: 'Farm Animals' },
    { title: '', zh: '', en: '' },
  ])('splits "$title"', ({ title, zh, en }) => {
    expect(splitCourseTitle(title)).toEqual({ zh, en });
  });
});
