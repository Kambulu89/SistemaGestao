import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { Api } from '../core/api';
import { Workspace } from '../core/workspace';
import { GlobalSearch } from './global-search';

describe('pesquisa global', () => {
  it('Escape antes de a pesquisa disparar: nenhum pedido nem resultados velhos', async () => {
    let calls = 0;
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        {
          provide: Api,
          useValue: {
            get: async () => {
              calls++;
              return [{ type: 'x', id: '1', title: 'velho' }];
            },
          },
        },
      ],
    });
    TestBed.inject(Workspace).context.set({ tenant: { id: 't' } } as never);
    const f = TestBed.createComponent(GlobalSearch);
    await f.whenStable();
    const input = (f.nativeElement as HTMLElement).querySelector<HTMLInputElement>(
      '#global-search',
    )!;
    input.value = 'ab';
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await new Promise((r) => setTimeout(r, 400));
    await f.whenStable();
    expect(calls).toBe(0);
    expect((f.nativeElement as HTMLElement).textContent).not.toContain('velho');
  });
});
