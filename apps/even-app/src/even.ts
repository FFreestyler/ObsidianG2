import {
  CreateStartUpPageContainer,
  MenuContainerProperty,
  MenuItemProperty,
  OsEventTypeList,
  RebuildPageContainer,
  StartUpPageCreateResult,
  TextContainerProperty,
  waitForEvenAppBridge,
} from '@evenrealities/even_hub_sdk';
import type { EvenAppBridge, EvenHubEvent } from '@evenrealities/even_hub_sdk';
import { getTextWidth } from '@evenrealities/pretext';
import type { Display, DisplayInput, Screen } from './navigation.ts';
import { fitLabel } from './reader.ts';

const width = 528;
const bodyID = 3;
const dictateID = 1;

function align(left: string, right: string, available: number) {
  const label = fitLabel(left, available - getTextWidth(right) - 12);
  if (!right) return label;
  const gap = available - getTextWidth(label) - getTextWidth(right);
  return label + ' '.repeat(Math.max(1, Math.floor(gap / getTextWidth(' ')))) + right;
}

function layout(screen: Screen) {
  const text = (containerID: number, containerName: string, yPosition: number, height: number,
    content: string, isEventCapture = 0) => new TextContainerProperty({
    containerID, containerName, xPosition: 24, yPosition, width, height, content, isEventCapture,
  });
  const hint = screen.mode === 'reader' ? align(screen.hint, 'Двойное — назад', 513) : screen.hint;
  const footer = text(2, 'hint', 246, 30, hint);
  footer.textColor = 2;
  const textObject = [text(1, 'title', 14, 30, align(screen.title, screen.meta ?? '', 514)), footer];
  for (const [id, y] of [[7, 47], [8, 237]]) {
    const rule = text(id, 'line' + id, y, 2, '');
    rule.borderWidth = 1;
    rule.borderColor = 4;
    textObject.push(rule);
  }
  if (screen.items) {
    // Text rows let the app keep the selected index, right column and scroll position in sync.
    screen.items.forEach((item, index) => {
      const selected = index === screen.selected;
      const marker = screen.mode === 'tasks' ? '' : item.favorite ? '★ ' : '□ ';
      const row = text(bodyID + index, 'row' + index, 54 + index * 45, 43,
        align(marker + item.label, item.detail ?? '', 494), index === 0 ? 1 : 0);
      row.borderWidth = selected ? 1 : 0;
      row.borderColor = 13;
      row.borderRadius = 4;
      row.paddingLength = 6;
      textObject.push(row);
    });
  } else {
    textObject.push(text(bodyID, 'body', 56, 179, screen.body ?? '', 1));
  }
  const menuObject = screen.canDictate ? new MenuContainerProperty({
    menuItems: [new MenuItemProperty({ itemName: 'Голосовой ввод', itemID: dictateID })],
  }) : undefined;
  return { containerTotalNum: textObject.length, textObject, menuObject };
}

export async function connectEven(): Promise<EvenAppBridge | null> {
  const host = window as Window & { flutter_inappwebview?: { callHandler?: unknown } };
  const ready = () => typeof host.flutter_inappwebview?.callHandler === 'function';
  if (!ready()) {
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timeout);
        window.removeEventListener('flutterInAppWebViewPlatformReady', finish);
        resolve();
      };
      const timeout = setTimeout(finish, 1800);
      window.addEventListener('flutterInAppWebViewPlatformReady', finish, { once: true });
    });
  }
  if (!ready()) return null;

  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      waitForEvenAppBridge(),
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new Error('Even Hub bridge timeout')), 5000);
      }),
    ]);
  } finally { clearTimeout(timeout); }
}

export async function evenDisplay(bridge: EvenAppBridge, initial: Screen,
  input: (event: DisplayInput) => void, failure: () => void): Promise<Display> {
  const startup = new CreateStartUpPageContainer(layout(initial));
  const result = await bridge.createStartUpPageContainer(startup);
  if (result !== StartUpPageCreateResult.success) {
    // Vite can reload the WebView while the simulator still owns a startup page.
    const reload = import.meta.env.DEV && performance.getEntriesByType('navigation')
      .some((entry) => (entry as PerformanceNavigationTiming).type === 'reload');
    if (!reload || !await bridge.rebuildPageContainer(new RebuildPageContainer(layout(initial)))) {
      throw new Error('Even Hub rejected the startup page');
    }
  }

  let latest = initial;
  let visible = initial;
  let drawing = Promise.resolve();
  let disposed = false;
  let tap: ReturnType<typeof setTimeout> | undefined;
  const unsubscribe = bridge.onEvenHubEvent((event: EvenHubEvent) => {
    const system = event.sysEvent?.eventType;
    if (system === OsEventTypeList.SYSTEM_EXIT_EVENT || system === OsEventTypeList.ABNORMAL_EXIT_EVENT) {
      dispose();
    } else if (event.menuItemClickEvent?.itemID === dictateID) {
      clearTimeout(tap);
      if (visible === latest && visible.canDictate) input({ type: 'dictate' });
    } else if (system === OsEventTypeList.FOREGROUND_ENTER_EVENT) {
      clearTimeout(tap);
    } else if (system === OsEventTypeList.DOUBLE_CLICK_EVENT) {
      clearTimeout(tap);
      input({ type: 'back' });
    } else if (system === OsEventTypeList.LONG_PRESS_EVENT && visible.canFavorite) {
      clearTimeout(tap);
      input({ type: 'favorite' });
    } else if (visible === latest && event.sysEvent &&
      (system ?? OsEventTypeList.CLICK_EVENT) === OsEventTypeList.CLICK_EVENT) {
      clearTimeout(tap);
      tap = setTimeout(() => input({ type: 'select' }), 300);
    } else if (visible === latest && event.textEvent &&
      (event.textEvent.containerID ?? bodyID) === bodyID) {
      if (event.textEvent.eventType === OsEventTypeList.SCROLL_TOP_EVENT) input({ type: 'previous' });
      if (event.textEvent.eventType === OsEventTypeList.SCROLL_BOTTOM_EVENT) input({ type: 'next' });
    }
  });

  function dispose() {
    disposed = true;
    clearTimeout(tap);
    unsubscribe();
  }

  return {
    show(screen) {
      if (latest.mode !== screen.mode || latest.selected !== screen.selected) clearTimeout(tap);
      latest = screen;
      drawing = drawing.then(async () => {
        if (disposed || latest !== screen || visible === screen) return;
        if (await bridge.rebuildPageContainer(new RebuildPageContainer(layout(screen)))) visible = screen;
        else failure();
      }).catch(failure);
    },
    close() {
      // Mode 1 hands confirmation to the OS. Stay keeps this page and its event subscription.
      clearTimeout(tap);
      void bridge.shutDownPageContainer(1).then((ok) => { if (!ok) failure(); }).catch(failure);
    },
    dispose,
  };
}
