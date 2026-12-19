// 勉強時間（v0.44.2。shared/study.js）：ホームの「勉強時間」の付箋（今日・今週・7 日の棒・今週多かったフォルダ）と、
// フォルダの画面の「今週 n分」の札。記録は app.js の studyMeter が数えて main に送る
import {esc} from '../ui-kit.js';
import {todayJst} from '../../shared/schedule.js';
import {studySummary, studyText} from '../../shared/study.js';
import {weekdayOf} from '../../shared/holidays.js';

const DAYS = '日月火水木金土';
const TOP = 3;

/** ホームの付箋（記録をやめている・この 7 日に記録がないときは出さない） */
export function studyCard(data, today = todayJst()) {
  if (data.settings?.studyTime === false) return '';
  const s = studySummary(data.study, today);
  if (!s.days.some((d) => d.seconds > 0)) return '';
  const max = Math.max(...s.days.map((d) => d.seconds), 1);
  const bars = s.days
    .map((d) => {
      const h = d.seconds ? Math.max(6, Math.round((d.seconds / max) * 100)) : 0;
      const label = `${Number(d.day.slice(5, 7))}月${Number(d.day.slice(8))}日（${DAYS[weekdayOf(d.day)]}） ${d.seconds ? studyText(d.seconds) : 'なし'}`;
      return `<li class="study__bar${d.day === today ? ' study__bar--today' : ''}" title="${esc(label)}" aria-label="${esc(label)}"><span class="study__fill" style="height: ${h}%"></span><span class="study__day" aria-hidden="true">${DAYS[weekdayOf(d.day)]}</span></li>`;
    })
    .join('');
  const names = new Map(data.courses.map((c) => [c.id, c]));
  const top = s.courses
    .filter((c) => names.has(c.courseId))
    .slice(0, TOP)
    .map(
      (c) =>
        `<li><button type="button" class="link" data-action="open-course" data-id="${esc(c.courseId)}">${esc(names.get(c.courseId).name)}</button><span class="muted">${esc(studyText(c.seconds))}</span></li>`
    )
    .join('');
  return `<section class="study card" aria-labelledby="study-title">
      <div class="tasks__head"><h2 class="home-sec" id="study-title">勉強時間</h2></div>
      <p class="study__sum"><span>今日 <b>${esc(s.today ? studyText(s.today) : '0分')}</b></span><span>今週 <b>${esc(s.week ? studyText(s.week) : '0分')}</b></span></p>
      <ol class="study__bars" aria-label="この 7 日の勉強時間">${bars}</ol>
      ${top ? `<ul class="study__top" aria-label="今週よく勉強したフォルダ">${top}</ul>` : ''}
    </section>`;
}

/** フォルダ・授業の画面の札：今週このフォルダで勉強した時間（なければ何も出さない） */
export function studyChip(data, course, today = todayJst()) {
  if (data.settings?.studyTime === false) return '';
  const sec = studySummary(data.study, today).courses.find((c) => c.courseId === course.id)?.seconds ?? 0;
  if (!sec) return '';
  return `<span class="study-chip" title="資料を開いていた時間とクイズを解いていた時間（月曜から）"><span class="ico ico--clock" aria-hidden="true"></span>今週 ${esc(studyText(sec))}</span>`;
}
