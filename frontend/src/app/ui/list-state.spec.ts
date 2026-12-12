import { vi } from 'vitest';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import type { Api } from '../core/api';
import { fromQueryParams, ListState, toApiQuery, toQueryParams } from './list-state';

@Component({ template: '' })
class Blank {}

describe('estado das listas na URL', () => {
  it('só põe na URL o que difere da predefinição', () => {
    expect(toQueryParams({ q: '  ', filters: { status: '' }, sort: null, offset: 0 })).toEqual({});
    expect(
      toQueryParams({
        q: ' ana ',
        filters: { status: 'ACTIVE', journalId: '' },
        sort: { field: 'email', direction: 'desc' },
        offset: 50,
      }),
    ).toEqual({ q: 'ana', status: 'ACTIVE', sort: 'email', direction: 'desc', offset: '50' });
  });

  it('da URL só aceita filtros e ordenações conhecidos', () => {
    const s = fromQueryParams(
      { q: 'x', status: 'ACTIVE', evil: '1', sort: 'password', offset: '-3' },
      ['status'],
      ['email'],
    );
    expect(s).toEqual({ q: 'x', filters: { status: 'ACTIVE' }, sort: null, offset: 0 });
    expect(fromQueryParams({ sort: 'email' }, [], ['email']).sort).toEqual({
      field: 'email',
      direction: 'asc',
    });
  });

  it('consulta da API com âmbito, filtros, ordenação e paginação', () => {
    expect(
      toApiQuery(
        {
          q: 'v',
          filters: { dateFrom: '2026-01-01' },
          sort: { field: 'number', direction: 'asc' },
          offset: 25,
        },
        25,
        { legalEntityId: 'le-1' },
      ),
    ).toEqual({
      legalEntityId: 'le-1',
      q: 'v',
      dateFrom: '2026-01-01',
      sort: 'number',
      direction: 'asc',
      limit: 25,
      offset: 25,
    });
  });
});

describe('pesquisa com espera', () => {
  it('abrir um registo antes de a pesquisa disparar não é cancelado pela pesquisa', async () => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'lista', component: Blank },
          // Detalhe lento (como uma rota carregada a pedido numa máquina ocupada): ainda está a navegar aos 300 ms.
          {
            path: 'lista/:id',
            component: Blank,
            canActivate: [() => new Promise<boolean>((r) => setTimeout(() => r(true), 500))],
          },
        ]),
      ],
    });
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/lista');
    const api = { page: async () => ({ items: [], total: 0 }) } as unknown as Api;
    const list = TestBed.runInInjectionContext(() => new ListState(api, { url: 'x' }));
    list.search('ana');
    const opened = router.navigateByUrl('/lista/42');
    await vi.advanceTimersByTimeAsync(600);
    await opened;
    expect(router.url).toBe('/lista/42');
    vi.useRealTimers();
  });
});
