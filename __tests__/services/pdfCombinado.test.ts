/**
 * Tests: PDF con varios documentos (src/services/api.ts)
 *  - analizarPdfCombinado sube el PDF como multipart al endpoint del expediente
 *  - un 422 muestra el mensaje del servidor (p. ej. PDF de más de 80 páginas)
 *  - confirmarPdfCombinado manda los grupos que revisó el asesor
 */
import * as SecureStore from 'expo-secure-store';
import { analizarPdfCombinado, confirmarPdfCombinado } from '../../src/services/api';

function mockFetch(status: number, body: unknown) {
  (global.fetch as jest.Mock).mockResolvedValueOnce({
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  });
}

const ANALISIS = {
  id: 7, total_paginas: 3,
  paginas: [{ numero: 1, tipo: 'acta_nacimiento', tipo_label: 'Acta de nacimiento', otra_persona: false, miniatura_url: 'https://x/p1' }],
  grupos: [{ tipo: 'acta_nacimiento', tipo_documento: 'Acta de nacimiento (2026)', seccion: 'acreditado', otra_persona: false, curp: null, paginas: [1] }],
  sin_identificar: [2, 3],
  opciones: [{ nombre: 'Acta de nacimiento (2026)', seccion: 'acreditado' }],
};

beforeEach(() => {
  (global.fetch as jest.Mock).mockReset();
  (SecureStore.getItemAsync as jest.Mock).mockResolvedValue('tok-123');
});

describe('analizarPdfCombinado', () => {
  it('sube el PDF al expediente y regresa la propuesta', async () => {
    mockFetch(201, { data: ANALISIS });

    const r = await analizarPdfCombinado(15, 'file:///cache/todo.pdf', 'todo.pdf');

    expect(r.grupos[0].tipo_documento).toBe('Acta de nacimiento (2026)');
    expect(r.sin_identificar).toEqual([2, 3]);
    const [url, opts] = (global.fetch as jest.Mock).mock.calls[0];
    expect(url).toMatch(/\/expedientes\/15\/documentos\/pdf-combinado$/);
    expect(opts.method).toBe('POST');
    expect(opts.headers.Authorization).toBe('Bearer tok-123');
    expect(opts.body).toBeInstanceOf(FormData);
  });

  it('muestra el error de validación del servidor', async () => {
    mockFetch(422, { message: 'x', errors: { archivo: ['El PDF tiene 120 páginas; el máximo es 80. Divídelo en dos.'] } });

    await expect(analizarPdfCombinado(15, 'file:///x.pdf', 'x.pdf')).rejects.toThrow('el máximo es 80');
  });
});

describe('confirmarPdfCombinado', () => {
  it('manda los grupos revisados', async () => {
    mockFetch(200, { message: 'Se guardaron 2 documentos.', data: [] });

    const grupos = [
      { tipo_documento: 'Acta de nacimiento (2026)', seccion: 'acreditado', paginas: [1] },
      { tipo_documento: 'Credencial de elector INE vigente (ambos lados)', seccion: 'acreditado', paginas: [2, 3] },
    ];
    const r = await confirmarPdfCombinado(15, 7, grupos);

    expect(r.message).toBe('Se guardaron 2 documentos.');
    const [url, opts] = (global.fetch as jest.Mock).mock.calls[0];
    expect(url).toMatch(/\/expedientes\/15\/documentos\/pdf-combinado\/7\/confirmar$/);
    expect(JSON.parse(opts.body)).toEqual({ grupos });
  });
});
