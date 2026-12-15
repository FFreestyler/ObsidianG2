import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate, setTimeout } from 'node:timers/promises';
import {
  MenuItemClickEvent, OsEventTypeList, StartUpPageCreateResult, Sys_ItemEvent,
  type EvenAppBridge, type EvenHubEvent, type RebuildPageContainer,
} from '@evenrealities/even_hub_sdk';
import { demoSource } from '../apps/even-app/src/demo.ts';
import { evenDisplay } from '../apps/even-app/src/even.ts';
import { parsePreferences } from '../apps/even-app/src/model.ts';
import { Navigation, setupScreen } from '../apps/even-app/src/navigation.ts';

test('Even SDK menu belongs to the open page and only root double tap requests OS confirmation', async () => {
  let receive!: (event: EvenHubEvent) => void;
  let latest!: RebuildPageContainer;
  const exits: number[] = [];
  let unsubscribed = false;
  const bridge = {
    async createStartUpPageContainer() { return StartUpPageCreateResult.success; },
    async rebuildPageContainer(page: RebuildPageContainer) { latest = page; return true; },
    async shutDownPageContainer(mode: number) { exits.push(mode); return true; },
    onEvenHubEvent(callback: typeof receive) {
      receive = callback;
      return () => { unsubscribed = true; };
    },
  } as unknown as EvenAppBridge;
  const source = demoSource();
  const pages = await source.pages(new AbortController().signal);
  const settings = parsePreferences('', pages, true);
  let navigation: Navigation;
  const display = await evenDisplay(bridge, setupScreen(), (event) => navigation.handle(event), () => assert.fail());
  const drafts: string[] = [];
  navigation = new Navigation(display, source, settings, () => assert.fail(), () => assert.fail(), {
    compose(note) { drafts.push(note.id); return true; },
  });
  const menu = () => latest.menuObject;
  const system = (eventType: OsEventTypeList) => receive({ sysEvent: new Sys_ItemEvent({ eventType }) });
  const menuClick = () => receive({ menuItemClickEvent: new MenuItemClickEvent({ itemID: 1 }) });
  navigation.update(pages, settings);
  await setImmediate();
  assert.equal(menu(), undefined);
  menuClick();
  assert.deepEqual(drafts, []);

  navigation.handle({ type: 'select', index: 1 });
  await setImmediate();
  const action = menu()?.menuItems?.[0];
  assert.equal(action?.itemName, 'Голосовой ввод');
  assert.equal(action?.itemID, 1);
  assert.ok(Buffer.byteLength(action!.itemName!) <= 32);
  system(OsEventTypeList.CLICK_EVENT);
  system(OsEventTypeList.FOREGROUND_ENTER_EVENT);
  menuClick();
  system(OsEventTypeList.FOREGROUND_EXIT_EVENT);
  await setImmediate();
  assert.deepEqual(drafts, ['work']);
  assert.equal(menu(), undefined);
  navigation.finishDraft();
  await setImmediate();
  assert.equal(menu()?.menuItems?.length, 1);
  system(OsEventTypeList.DOUBLE_CLICK_EVENT);
  await setImmediate();
  assert.deepEqual(exits, []);
  assert.equal(menu(), undefined);
  system(OsEventTypeList.CLICK_EVENT);
  system(OsEventTypeList.DOUBLE_CLICK_EVENT);
  await setTimeout(340);
  assert.deepEqual(exits, [1]);
  assert.equal(unsubscribed, false);
  assert.equal(menu(), undefined);
  assert.match(latest.textObject![0].content!, /Мои страницы.*2 \/ 8/u);
  system(OsEventTypeList.SYSTEM_EXIT_EVENT);
  assert.equal(unsubscribed, true);
});
