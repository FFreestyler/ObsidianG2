import type { PageSummary } from '../../../packages/shared/api.ts';
import { duplicateTitles, folderLabel, folderNames, folderOf, visiblePages, type Preferences } from './model.ts';

const folders = document.querySelector<HTMLElement>('#folders')!;
const select = (name: string) => document.querySelector<HTMLSelectElement>('#' + name)!;
const today = select('today');
const week = select('week');
const widget = select('widget');
const language = select('language');
const interval = select('interval');
const destination = select('destination');

function choices(field: HTMLSelectElement, values: [string, string][], value: string) {
  field.replaceChildren(...values.map(([label, key]) => new Option(label, key)));
  field.value = value;
  if (field.selectedIndex < 0 && value) field.add(new Option('Недоступно', value, false, true));
}

function selectedFolders() {
  return Array.from(folders.querySelectorAll('input:checked'), (input) => (input as HTMLInputElement).value);
}

export function readPreferences(current: Preferences): Preferences {
  return {
    folders: selectedFolders(), favorites: current.favorites, today: today.value, week: week.value,
    widget: widget.value, interval: Number(interval.value), language: language.value, destination: destination.value,
  };
}

export function renderChoices(pages: PageSummary[], settings: Preferences) {
  const enabled = visiblePages(pages, settings);
  const duplicates = duplicateTitles(enabled);
  const items = enabled.map<[string, string]>((page) => [
    duplicates.has(page.title) ? page.title + ' · ' + folderOf(page) : page.title, page.id,
  ]);
  choices(today, [['По дате', ''], ...items], settings.today);
  choices(week, [['Plans/Неделя', ''], ...items], settings.week);
  choices(widget, [['Сегодня', 'today'], ['На неделю', 'week'], ...items], settings.widget);
  const available = settings.folders;
  const target = available.includes(settings.destination) ? settings.destination : available[0] ?? '';
  choices(destination, available.map((name) => [folderLabel(name), name]), target);
  destination.disabled = !available.length;
  if (destination.disabled) destination.add(new Option('Нет папок', ''));
}

export function renderPreferences(pages: PageSummary[], settings: Preferences) {
  folders.replaceChildren();
  for (const name of folderNames(pages)) {
    const row = document.createElement('label');
    const icon = document.createElement('i');
    icon.className = 'folder';
    icon.setAttribute('aria-hidden', 'true');
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.value = name;
    check.checked = settings.folders.includes(name);
    row.append(icon, folderLabel(name), check);
    folders.append(row);
  }
  if (!folders.childElementCount) folders.textContent = 'Нет папок с доступными страницами.';
  renderChoices(pages, settings);
  language.value = settings.language;
  interval.value = String(settings.interval);
}
