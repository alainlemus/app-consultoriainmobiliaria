/**
 * Tests: Simulador FOVISSSTE
 *  - capturar los 5 seguros calcula el sueldo base quincenal como la SOFOM (÷ 0.10625)
 *  - calcular manda las plazas y muestra el monto
 *  - desde el inicio: guardar en un prospecto elegido o crear uno nuevo con la simulación
 *  - desde un prospecto: guarda ligada a ese prospecto
 */
import React from 'react';
import { Alert } from 'react-native';
import { render, fireEvent, waitFor } from '@testing-library/react-native';

jest.mock('../../src/services/api', () => ({
  getParametrosSimulador: jest.fn(() => Promise.resolve({
    tasas: { uma: { min: 2, max: 6, default: 4 }, pesos: { min: 8, max: 11, default: 10 } },
    plazo_maximo: 30, uma_mensual: 3566.22, tope_uma: 1854434.4, tope_pesos: 1405090,
  })),
  leerTalon:          jest.fn(),
  calcularSimulacion: jest.fn(),
  guardarSimulacion:  jest.fn(() => Promise.resolve({ id: 33 })),
  getContactos:       jest.fn(() => Promise.resolve({ data: [{ id: 9, nombre: 'María López', telefono: '7711112222' }] })),
}));
import * as api from '../../src/services/api';

const mockParams: { current: Record<string, string> } = { current: {} };
jest.mock('expo-router', () => ({
  router: { back: jest.fn(), push: jest.fn(), replace: jest.fn() },
  useLocalSearchParams: () => mockParams.current,
}));
import { router } from 'expo-router';

const RESULTADO = {
  modalidad: 'activo', esquema: 'uma', plazas: [], sueldo_base_quincenal: 11738.07, sueldo_base_mensual: 23476.14,
  porcentaje_pago: 35, pago_maximo_mensual: 8216.65, pago_maximo_quincenal: 4108.33, tasa_anual: 4, plazo_anios: 30,
  monto_por_capacidad: 1721000, tope: 1854434.4, llego_al_tope: false, monto_credito: 1721000, subcuenta: 0,
  valor_vivienda: 1721000, mensualidad: 8216.65, avisos: [], notas: ['Estimado.'],
};

// eslint-disable-next-line @typescript-eslint/no-require-imports
const Pantalla = require('../../app/simulador').default;

const SEGUROS: [string, string][] = [
  ['204A · Seguro de retiro', '718.96'],
  ['202A · Salud trabajadores en activo', '322.80'],
  ['202B · Salud trabajadores pensionados', '73.36'],
  ['204B · Invalidez y vida', '73.36'],
  ['204C · Servicios sociales y culturales', '58.69'],
];

beforeEach(() => {
  jest.clearAllMocks();
  mockParams.current = {};
  (api.calcularSimulacion as jest.Mock).mockResolvedValue(RESULTADO);
});

async function capturarYCalcular() {
  const utils = render(<Pantalla />);
  SEGUROS.forEach(([label, v]) => fireEvent.changeText(utils.getByLabelText(label), v));
  fireEvent.press(utils.getByText('Calcular'));
  await waitFor(() => expect(utils.getByText('Monto estimado del crédito')).toBeTruthy());
  return utils;
}

it('calcula el sueldo base quincenal de la plaza como la SOFOM', () => {
  const { getByLabelText, getByText } = render(<Pantalla />);
  SEGUROS.forEach(([label, v]) => fireEvent.changeText(getByLabelText(label), v));
  expect(getByText('$11,738.07')).toBeTruthy();
});

it('calcular manda las plazas capturadas y muestra el monto', async () => {
  const { getByText } = await capturarYCalcular();

  const entrada = (api.calcularSimulacion as jest.Mock).mock.calls[0][0];
  expect(entrada).toMatchObject({ modalidad: 'activo', esquema: 'uma', tasa: 4, plazo: 30 });
  expect(entrada.plazas[0]).toEqual({ retiro: 718.96, salud_activo: 322.8, salud_pensionados: 73.36, invalidez: 73.36, servicios: 58.69 });
  expect(getByText('$1,721,000.00')).toBeTruthy();
});

it('desde el inicio: guardar en un prospecto elegido', async () => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const { getByText } = await capturarYCalcular();

  fireEvent.press(getByText('Guardar en un prospecto'));
  await waitFor(() => expect(getByText('María López')).toBeTruthy());
  fireEvent.press(getByText('María López'));

  await waitFor(() => expect(api.guardarSimulacion).toHaveBeenCalledWith(expect.objectContaining({ modalidad: 'activo' }), 9));
});

it('desde el inicio: crear prospecto nuevo con la simulación', async () => {
  const { getByText } = await capturarYCalcular();

  fireEvent.press(getByText('Crear prospecto nuevo con esta simulación'));

  await waitFor(() => expect(router.push).toHaveBeenCalledWith({ pathname: '/prospectos/nuevo', params: { simulacionId: '33' } }));
  expect((api.guardarSimulacion as jest.Mock).mock.calls[0][1]).toBeUndefined();
});

it('desde un prospecto: guarda ligada a ese prospecto', async () => {
  mockParams.current = { contactoId: '9', contactoNombre: 'María López' };
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const { getByText, queryByText } = await capturarYCalcular();

  expect(getByText('Para María López')).toBeTruthy();
  expect(queryByText('Crear prospecto nuevo con esta simulación')).toBeNull();
  fireEvent.press(getByText('Guardar en el prospecto'));

  await waitFor(() => expect(api.guardarSimulacion).toHaveBeenCalledWith(expect.any(Object), 9));
});

it('leer el talón llena los 5 seguros', async () => {
  (api.leerTalon as jest.Mock).mockResolvedValue([{
    pagina: 1, quincena: '22', completo: true, revisar: false, sueldo_base_quincenal: 11738.07,
    seguros: { retiro: 718.96, salud_activo: 322.8, salud_pensionados: 73.36, invalidez: 73.36, servicios: 58.69 },
  }]);
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const picker = require('expo-document-picker');
  picker.getDocumentAsync = jest.fn(() => Promise.resolve({ canceled: false, assets: [{ uri: 'file:///t.pdf', name: 't.pdf', mimeType: 'application/pdf' }] }));

  const { getByText, getByLabelText } = render(<Pantalla />);
  fireEvent.press(getByText('Subir PDF o foto'));

  await waitFor(() => expect(getByLabelText('204A · Seguro de retiro').props.value).toBe('718.96'));
  expect(getByText('$11,738.07')).toBeTruthy();
});
