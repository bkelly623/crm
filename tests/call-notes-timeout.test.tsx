// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, act } from '@testing-library/react';
import { InlineLeadWork } from '@/components/dialer/inline-lead-work';
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });
it('retains notes and releases saving when readback hangs', async () => {
 let reads = 0;
 vi.stubGlobal('fetch', vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
  if (init?.method === 'PATCH') return Response.json({ok:true});
  if (++reads === 1) return Response.json({lead:{id:'lead-1',callNotes:null,notes:'source metadata'}});
  return new Promise<Response>(() => undefined);
 }));
 render(<InlineLeadWork leadId="lead-1" onClose={() => undefined} />);
 const input = await screen.findByLabelText('Call notes');
 await act(async () => {});
 vi.useFakeTimers();
 fireEvent.change(input,{target:{value:'My note'}});
 await act(async () => { fireEvent.click(screen.getByRole('button',{name:'Save notes'})); });
 await act(async () => { await vi.advanceTimersByTimeAsync(12001); });
 expect(screen.getByText(/Could not confirm notes saved/)).toBeTruthy();
 expect(input).toHaveProperty('value','My note');
 expect(screen.getByRole('button',{name:'Save notes'})).toHaveProperty('disabled',false);
});
