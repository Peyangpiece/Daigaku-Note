// 試験日のカウントダウン（v0.44.1。migrations/0022）：フォルダ・授業に試験日を入れると、ホームの「試験まで」の付箋と
// フォルダの画面に、あと何日かを出す。資格の勉強をする社会人が主な相手（大学の授業でも使える）。副作用なし

/** 日付の形（YYYY-MM-DD で、ある日）か */
export function validExamDate(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** today（YYYY-MM-DD）から試験日まで、あと何日か（当日は 0、過ぎたら負） */
export function daysUntil(date, today) {
  return Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400_000);
}

/** あと何日かの言い方 */
export function countdownText(days) {
  if (days === 0) return '今日が試験日';
  if (days === 1) return '明日が試験日';
  if (days > 0) return `あと ${days} 日`;
  return '試験日を過ぎました';
}

/** 日付の言い方（2027年2月28日（日）） */
export function examDateText(date) {
  const [y, m, d] = date.split('-').map(Number);
  const w = '日月火水木金土'[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${y}年${m}月${d}日（${w}）`;
}

/**
 * ホームに出す、これからの試験（近い順）。消した・隠したものと、過ぎたものは出さない
 * @returns {{course: object, date: string, days: number}[]}
 */
export function upcomingExams(courses, today) {
  return (courses ?? [])
    .filter((c) => !c.hidden && validExamDate(c.exam_date ?? ''))
    .map((c) => ({course: c, date: c.exam_date, days: daysUntil(c.exam_date, today)}))
    .filter((x) => x.days >= 0)
    .sort((a, b) => a.days - b.days || a.course.name.localeCompare(b.course.name, 'ja'));
}
