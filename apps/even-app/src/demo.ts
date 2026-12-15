import type { PageSummary } from '../../../packages/shared/api.ts';
import { localDate, type Note, type Source } from './model.ts';

// Public examples for the development preview. No access to the Bridge or its credentials.
export function demoSource(): Source {
  const now = new Date();
  const updatedAt = now.toISOString();
  const pages: PageSummary[] = [];
  const notes = new Map<string, Note>();

  function add(id: string, folder: string, title: string, text: string, tasks: string[] = [], done = 0) {
    const summary = { id, title, relativePath: `${folder}/${title}.md`, updatedAt };
    pages.push(summary);
    const items = tasks.map((label, index) => ({ text: label, checked: index >= tasks.length - done }));
    const rows = items.map((item) => (item.checked ? '[x] ' : '[ ] ') + item.text);
    notes.set(id, {
      ...summary, text: [text, rows.join('\n')].filter(Boolean).join('\n\n'),
      tasks: items, progress: { completed: done, total: items.length },
    });
  }

  add('daily', 'Daily Notes', localDate(now), 'Планы на день', [
    'Проверить API', 'Обновить тест-кейсы', 'Прочитать документацию',
    'Утренняя тренировка', 'Составить план на день',
  ], 2);
  add('weekly', 'Plans', 'Неделя', 'План на неделю', [
    'Согласовать макеты', 'Протестировать жесты', 'Записаться к врачу', 'Составить меню',
    'Собрать отзывы', 'Обновить календарь', 'Купить билеты', 'Подвести итоги',
    'Подготовить заметки', 'Проверить почту', 'Собрать команду', 'Провести встречу',
  ], 4);
  add('december', 'Plans', 'Планы на декабрь', 'Декабрь', [
    'Закончить курс', 'Прочитать книгу', 'Подготовить отчёт', 'Подобрать подарки',
    'Заказать доставку', 'Запланировать отпуск', 'Разобрать фото', 'Встретиться с друзьями',
    'Продлить абонемент', 'Сверить расходы', 'Записаться на курс', 'Разобрать архив',
    'Обновить список книг', 'Купить ёлку', 'Забрать заказ',
  ], 7);
  add('work', 'Projects', 'Рабочие задачи', 'Проект G2', [
    'Собрать прототип', 'Показать макеты', 'Проверить шрифты', 'Обсудить сроки',
    'Собрать обратную связь', 'Провести интервью', 'Выбрать SDK', 'Согласовать план',
  ], 3);
  add('goals', 'Plans', 'Личные цели', 'Цели на месяц', [
    'Закончить курс', 'Прочитать книгу', 'Сходить на выставку',
    'Начать бегать', 'Выбрать маршрут', 'Записаться на плавание',
  ], 2);
  add('ideas', 'Projects', 'Идеи проектов',
    'Приложения для Even G2\n\nСоздать персональный органайзер с голосовым вводом и возможностью быстрой записи новых идей.\n\nСледующий этап — интеграция API.\n\nПроверить, удобно ли читать заметки в движении. Сохранить короткие подсказки для жестов.\n\nПоказать коллегам оба размера виджета и собрать отзывы.');
  add('inbox', 'Inbox', 'Мои идеи', 'Создать приложение для просмотра планов и заметок в очках.');
  add('books', 'Inbox', 'Книги', 'Список книг для отпуска\n\nВыбрать две книги и сохранить интересные цитаты в заметках.');
  return {
    async pages() {
      const order = ['december', 'work', 'goals', 'ideas', 'inbox', 'books', 'daily', 'weekly'];
      return [...pages].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
    },
    async page(id) {
      const note = notes.get(id);
      if (!note) throw new Error('Unknown demo page');
      return note;
    },
  };
}
