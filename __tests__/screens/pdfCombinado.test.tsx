/**
 * Tests: pantalla «Subir PDF con varios documentos»
 *  - elegir el PDF muestra la propuesta con los documentos y las páginas sin identificar
 *  - asignar una página sin identificar a un documento y guardar manda los grupos correctos
 *  - si quedan páginas sin asignar, pide confirmación antes de guardar
 */
import React from 'react';
import { Alert } from 'react-native';
import { render, fireEvent, waitFor, act } from '@testing-library/react-native';

jest.mock('expo-document-picker', () => ({
  getDocumentAsync: jest.fn(() => Promise.resolve({
    canceled: false, assets: [{ uri: 'file:///cache/todo.pdf', name: 'todo.pdf', size: 1000 }],
  })),
}));

jest.mock('../../src/services/api', () => ({
  analizarPdfCombinado:  jest.fn(),
  confirmarPdfCombinado: jest.fn(() => Promise.resolve({ message: 'Se guardaron 2 documentos.' })),
}));
import * as api from '../../src/services/api';

jest.mock('expo-router', () => ({
  router: { back: jest.fn(), push: jest.fn(), replace: jest.fn() },
  useLocalSearchParams: () => ({ expedienteId: '15' }),
}));

const ANALISIS = {
  id: 7, total_paginas: 3,
  paginas: [1, 2, 3].map(n => ({ numero: n, tipo: null, tipo_label: null, otra_persona: false, miniatura_url: `https://x/p${n}` })),
  grupos: [{ tipo: 'acta_nacimiento', tipo_documento: 'Acta de nacimiento (2026)', seccion: 'acreditado', otra_persona: false, curp: null, paginas: [1] }],
  sin_identificar: [2, 3],
  opciones: [
    { nombre: 'Acta de nacimiento (2026)', seccion: 'acreditado' },
    { nombre: 'Credencial de elector INE vigente (ambos lados)', seccion: 'acreditado' },
  ],
};

// eslint-disable-next-line @typescript-eslint/no-require-imports
const Pantalla = require('../../app/expedientes/pdf-combinado').default;

beforeEach(() => {
  jest.clearAllMocks();
  (api.analizarPdfCombinado as jest.Mock).mockResolvedValue(ANALISIS);
});

async function abrirPropuesta() {
  const utils = render(<Pantalla />);
  fireEvent.press(utils.getByText('Elegir PDF'));
  await waitFor(() => expect(utils.getByText('Acta de nacimiento (2026)')).toBeTruthy());
  return utils;
}

it('muestra la propuesta con documentos y páginas sin identificar', async () => {
  const { getByText } = await abrirPropuesta();

  expect(api.analizarPdfCombinado).toHaveBeenCalledWith(15, 'file:///cache/todo.pdf', 'todo.pdf');
  expect(getByText('Sin identificar (2)')).toBeTruthy();
  expect(getByText('Guardar 1 documento')).toBeTruthy();
});

it('asignar páginas a un documento nuevo y guardar manda los grupos revisados', async () => {
  const { getByText, getByLabelText, getAllByText } = await abrirPropuesta();

  // Página 2 → INE (documento nuevo); página 3 → INE (ya existe, se suma)
  fireEvent.press(getByLabelText('Página 2'));
  fireEvent.press(getByText('Credencial de elector INE vigente (ambos lados)'));
  fireEvent.press(getByLabelText('Página 3'));
  fireEvent.press(getAllByText('Credencial de elector INE vigente (ambos lados)').slice(-1)[0]);

  await waitFor(() => expect(getByText('Guardar 2 documentos')).toBeTruthy());
  const alerta = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  fireEvent.press(getByText('Guardar 2 documentos'));

  await waitFor(() => expect(api.confirmarPdfCombinado).toHaveBeenCalledWith(15, 7, [
    { tipo_documento: 'Acta de nacimiento (2026)', seccion: 'acreditado', paginas: [1] },
    { tipo_documento: 'Credencial de elector INE vigente (ambos lados)', seccion: 'acreditado', paginas: [2, 3] },
  ]));
  alerta.mockRestore();
});

it('con páginas sin asignar pide confirmación antes de guardar', async () => {
  const { getByText } = await abrirPropuesta();
  const alerta = jest.spyOn(Alert, 'alert').mockImplementation(() => {});

  fireEvent.press(getByText('Guardar 1 documento'));

  expect(alerta).toHaveBeenCalledWith('Páginas sin asignar', expect.stringContaining('2, 3'), expect.any(Array));
  expect(api.confirmarPdfCombinado).not.toHaveBeenCalled();

  // «Guardar así» sí guarda
  const botones = alerta.mock.calls[0][2] as { text: string; onPress?: () => void }[];
  await act(async () => { botones.find(b => b.text === 'Guardar así')!.onPress!(); });
  await waitFor(() => expect(api.confirmarPdfCombinado).toHaveBeenCalled());
  alerta.mockRestore();
});
