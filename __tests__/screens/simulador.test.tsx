/**
 * Tests: pantalla Simulador FOVISSSTE
 *  - calcula en el teléfono (sin esperar a la red) igual que la SOFOM
 *  - leer el talón llena los 5 seguros y el neto
 *  - desde el inicio: guardar en un prospecto elegido o crear uno nuevo con la simulación
 *  - desde un prospecto: guarda ligada a ese prospecto
 *  - sin internet: avisa que hay que capturar a mano y guarda en cola
 */
import React from 'react';
import { Alert } from 'react-native';
import { render, fireEvent, waitFor, act } from '@testing-library/react-native';

jest.mock('../../src/services/api', () => ({
  getParametrosSimulador: jest.fn(() => new Promise(() => {})), // la red no responde: se usan los parámetros guardados
  leerTalon:         jest.fn(),
  guardarSimulacion: jest.fn(() => Promise.resolve({ id: 33 })),
  getContactos:      jest.fn(() => Promise.resolve({ data: [{ id: 9, nombre: 'María López', telefono: '7711112222' }] })),
}));
import * as api from '../../src/services/api';

const mockSync = { online: true, encolar: jest.fn(() => Promise.resolve('local-1')) };
jest.mock('../../src/contexts/SyncContext', () => ({ useSyncContext: () => mockSync }));

jest.mock('../../src/services/offline', () => ({
  getCacheContactos: jest.fn(() => Promise.resolve([
    { id: 9, nombre: 'María López', telefono: '7711112222' },
    { id: 0, nombre: 'Ana Sin Señal', _local_id: 'loc-77', _pendiente_sync: true },
    { id: 0, nombre: 'Sin id local' },
  ])),
}));

const mockParams: { current: Record<string, string> } = { current: {} };
jest.mock('expo-router', () => ({
  router: { back: jest.fn(), push: jest.fn(), replace: jest.fn() },
  useLocalSearchParams: () => mockParams.current,
}));
import { router } from 'expo-router';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const Pantalla = require('../../app/simulador').default;

const SEGUROS: [string, string][] = [
  ['204A · Seguro de retiro', '718.96'],
  ['202A · Salud trabajadores en activo', '322.80'],
  ['202B · Salud trabajadores pensionados', '73.36'],
  ['204B · Invalidez y vida', '73.36'],
  ['204C · Servicios sociales y culturales', '58.69'],
];
const NETO = 'Importe neto de la quincena (para revisar liquidez)';

beforeEach(() => {
  jest.clearAllMocks();
  mockParams.current = {};
  mockSync.online = true;
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});

async function capturarYCalcular(conNeto = true) {
  const utils = render(<Pantalla />);
  await act(async () => {});
  SEGUROS.forEach(([label, v]) => fireEvent.changeText(utils.getByLabelText(label), v));
  if (conNeto) fireEvent.changeText(utils.getByLabelText(NETO), '11436.18');
  fireEvent.press(utils.getByText('Calcular'));
  await waitFor(() => expect(utils.getByText('Monto estimado del crédito')).toBeTruthy());
  return utils;
}

it('calcula en el teléfono: sueldo base, descuento quincenal, liquidez y monto', async () => {
  const { getByText, getAllByText } = await capturarYCalcular();

  expect(getAllByText('$11,738.07').length).toBeGreaterThan(0);
  expect(getByText('$1,721,069.49')).toBeTruthy();
  expect(getByText('$3,521.42 por quincena')).toBeTruthy();
  expect(getByText(/Tiene liquidez: le quedan \$7,914.76/)).toBeTruthy();
});

it('sin datos no calcula y pide el talón', async () => {
  const { getByText } = render(<Pantalla />);
  await act(async () => {});
  fireEvent.press(getByText('Calcular'));
  expect(Alert.alert).toHaveBeenCalledWith('Faltan datos', expect.stringContaining('talón'));
});

it('desde el inicio: guardar en un prospecto elegido', async () => {
  const { getByText } = await capturarYCalcular();

  fireEvent.press(getByText('Guardar en un prospecto'));
  await waitFor(() => expect(getByText('María López')).toBeTruthy());
  fireEvent.press(getByText('María López'));

  await waitFor(() => expect(api.guardarSimulacion).toHaveBeenCalledWith(expect.objectContaining({ modalidad: 'activo' }), 9));
  const entrada = (api.guardarSimulacion as jest.Mock).mock.calls[0][0];
  expect(entrada.plazas[0]).toEqual({ retiro: 718.96, salud_activo: 322.8, salud_pensionados: 73.36, invalidez: 73.36, servicios: 58.69, neto: 11436.18 });
});

it('desde el inicio: crear prospecto nuevo lleva la simulación al formulario', async () => {
  const { getByText } = await capturarYCalcular();

  fireEvent.press(getByText('Crear prospecto nuevo con esta simulación'));

  const llamada = (router.push as jest.Mock).mock.calls[0][0];
  expect(llamada.pathname).toBe('/prospectos/nuevo');
  expect(JSON.parse(llamada.params.simulacion)).toMatchObject({ modalidad: 'activo', esquema: 'uma' });
  expect(api.guardarSimulacion).not.toHaveBeenCalled();
});

it('desde un prospecto: guarda ligada a ese prospecto', async () => {
  mockParams.current = { contactoId: '9', contactoNombre: 'María López' };
  const { getByText, queryByText } = await capturarYCalcular();

  expect(getByText('Para María López')).toBeTruthy();
  expect(queryByText('Crear prospecto nuevo con esta simulación')).toBeNull();
  fireEvent.press(getByText('Guardar en el prospecto'));

  await waitFor(() => expect(api.guardarSimulacion).toHaveBeenCalledWith(expect.any(Object), 9));
});

it('leer el talón llena los 5 seguros y el neto', async () => {
  (api.leerTalon as jest.Mock).mockResolvedValue([{
    pagina: 3, quincena: '22', completo: true, revisar: false, sueldo_base_quincenal: 11738.07, neto: 11436.18, talones_en_archivo: 3,
    seguros: { retiro: 718.96, salud_activo: 322.8, salud_pensionados: 73.36, invalidez: 73.36, servicios: 58.69 },
  }]);
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const picker = require('expo-document-picker');
  picker.getDocumentAsync = jest.fn(() => Promise.resolve({ canceled: false, assets: [{ uri: 'file:///t.pdf', name: 't.pdf', mimeType: 'application/pdf' }] }));

  const { getByText, getByLabelText } = render(<Pantalla />);
  await act(async () => {});
  fireEvent.press(getByText('Subir PDF o foto'));

  await waitFor(() => expect(getByLabelText('204A · Seguro de retiro').props.value).toBe('718.96'));
  expect(getByLabelText(NETO).props.value).toBe('11436.18');
  expect(Alert.alert).toHaveBeenCalledWith('Talón leído', expect.stringContaining('último talón (quincena 22) de 3'));
});

it('sin internet: avisa que hay que capturar a mano, calcula igual y guarda en cola', async () => {
  mockSync.online = false;
  mockParams.current = { contactoId: '9', contactoNombre: 'María López' };
  const { getByText } = await capturarYCalcular();

  expect(getByText(/Sin internet: captura a mano/)).toBeTruthy();

  fireEvent.press(getByText('Subir PDF o foto'));
  expect(api.leerTalon).not.toHaveBeenCalled();
  expect(Alert.alert).toHaveBeenCalledWith('Sin internet', expect.stringContaining('Captura a mano'));

  fireEvent.press(getByText('Guardar en el prospecto'));
  await waitFor(() => expect(mockSync.encolar).toHaveBeenCalledWith('crear_simulacion', expect.objectContaining({ contacto_id: 9, modalidad: 'activo' })));
  expect(api.guardarSimulacion).not.toHaveBeenCalled();
});

it('pensionado: plazo de 20 años', async () => {
  const { getByText, getByLabelText } = render(<Pantalla />);
  await act(async () => {});
  fireEvent.press(getByText('Pensionado'));
  fireEvent.changeText(getByLabelText('Pensión mensual'), '20000');
  fireEvent.press(getByText('Calcular'));
  await waitFor(() => expect(getByText('4 % · 20 años')).toBeTruthy());
  expect(getByText('$2,000.00 por quincena')).toBeTruthy();
});

it('si la señal parpadea no se borra la tasa capturada', async () => {
  const utils = render(<Pantalla />);
  await act(async () => {});
  fireEvent.press(utils.getByText('En pesos'));
  fireEvent.changeText(utils.getByLabelText('Tasa anual % (8–11)'), '10.5');

  mockSync.online = false;
  utils.rerender(<Pantalla />);
  await act(async () => {});
  mockSync.online = true;
  utils.rerender(<Pantalla />);
  await act(async () => {});

  expect(utils.getByLabelText('Tasa anual % (8–11)').props.value).toBe('10.5');
});

it('tasa o edad fuera de rango no calcula', async () => {
  const utils = render(<Pantalla />);
  await act(async () => {});
  SEGUROS.forEach(([label, v]) => fireEvent.changeText(utils.getByLabelText(label), v));
  fireEvent.changeText(utils.getByLabelText('Edad (opcional)'), '15');
  fireEvent.press(utils.getByText('Calcular'));
  expect(Alert.alert).toHaveBeenCalledWith('Faltan datos', expect.stringContaining('edad'));
  expect(utils.queryByText('Monto estimado del crédito')).toBeNull();
});

it('conyugal: suma el crédito INFONAVIT del cónyuge sin la parte de escrituras', async () => {
  const utils = render(<Pantalla />);
  await act(async () => {});
  SEGUROS.forEach(([label, v]) => fireEvent.changeText(utils.getByLabelText(label), v));
  fireEvent.press(utils.getByText('Crédito conyugal: el cónyuge cotiza en INFONAVIT'));
  fireEvent.changeText(utils.getByLabelText('Crédito INFONAVIT del cónyuge (precalificación)'), '800000');
  fireEvent.press(utils.getByText('Calcular'));

  await waitFor(() => expect(utils.getByText(/INFONAVIT del cónyuge \$760,000.00/)).toBeTruthy());
});

it('sin internet: se puede guardar en un prospecto creado sin señal que aún no se sube', async () => {
  mockSync.online = false;
  const utils = await capturarYCalcular();

  fireEvent.press(utils.getByText('Guardar en un prospecto'));
  await waitFor(() => expect(utils.getByText('Ana Sin Señal')).toBeTruthy());
  expect(utils.getByText('Pendiente de subir')).toBeTruthy();
  expect(utils.queryByText('Sin id local')).toBeNull();

  fireEvent.press(utils.getByText('Ana Sin Señal'));
  await waitFor(() => expect(mockSync.encolar).toHaveBeenCalledWith('crear_simulacion', expect.objectContaining({ contacto_local: 'loc-77', modalidad: 'activo' })));
  expect(api.guardarSimulacion).not.toHaveBeenCalled();
});
