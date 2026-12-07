/**
 * Tests: calculadora FOVISSSTE dentro del teléfono (src/utils/simuladorFovissste.ts).
 * Deben dar los MISMOS números que el servidor (tests/Feature/SimuladorFovisssteTest.php),
 * con un talón ISSSTE real anonimizado.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  calcularLocal, guardarParametros, leerParametros, PARAMETROS_POR_DEFECTO, sueldoBaseDePlaza,
} from '../../src/utils/simuladorFovissste';

const TALON = { retiro: 718.96, salud_activo: 322.8, salud_pensionados: 73.36, invalidez: 73.36, servicios: 58.69 };
const P = PARAMETROS_POR_DEFECTO;

it('sueldo base de la plaza como la hoja de la SOFOM', () => {
  const r = sueldoBaseDePlaza(TALON);
  expect(r.suma_seguros).toBe(1247.17);
  expect(r.sueldo_base_quincenal).toBeCloseTo(11738.07, 2);
  expect(r.revisar).toBe(false);
  expect(sueldoBaseDePlaza({ ...TALON, retiro: 71.89 }).revisar).toBe(true);
});

it('activo: 30 % en cada plaza, monto con 30 % + 5 % de la dependencia, igual que el servidor', () => {
  const r = calcularLocal({ modalidad: 'activo', esquema: 'uma', tasa: 4, plazo: 30, plazas: [{ ...TALON, neto: 11436.18 }] }, P);

  expect(r.sueldo_base_mensual).toBeCloseTo(23476.14, 1);
  expect(r.porcentaje_pago).toBe(30);
  expect(r.pago_maximo_mensual).toBeCloseTo(7042.84, 1);
  expect(r.pago_maximo_quincenal).toBeCloseTo(3521.42, 1);
  expect(r.aportacion_dependencia_mensual).toBeCloseTo(1173.81, 1);
  expect(r.monto_credito).toBeCloseTo(1721069.49, 0); // mismo valor que muestra el panel
  expect(r.mensualidad).toBeCloseTo(7042.84, 1);
  expect(r.liquidez).toMatchObject({ alcanza: true });
  expect(r.liquidez!.le_queda).toBeCloseTo(7914.76, 1);
  expect(r.avisos).toEqual([]);
});

it('liquidez por plaza: avisa la plaza que no alcanza', () => {
  const r = calcularLocal({ modalidad: 'activo', esquema: 'uma', plazas: [{ ...TALON, neto: 11436.18 }, { ...TALON, neto: 2000 }] }, P);
  expect(r.plazas[1].alcanza).toBe(false);
  expect(r.liquidez!.alcanza).toBe(false);
  expect(r.avisos.join(' ')).toContain('Sin liquidez en la plaza 2');
});

it('pensionado: 20 % y 20 años; programa Mujeres sugiere 3.5 %', () => {
  const pen = calcularLocal({ modalidad: 'pensionado', esquema: 'uma', pension_mensual: 20000 }, P);
  expect(pen.porcentaje_pago).toBe(20);
  expect(pen.pago_maximo_mensual).toBe(4000);
  expect(pen.plazo_anios).toBe(20);

  const muj = calcularLocal({ modalidad: 'activo', esquema: 'uma', programa: 'mujeres', sueldo_base_mensual: 20000 }, P);
  expect(muj.tasa_anual).toBe(3.5);
  expect(muj.avisos).toEqual([]);
});

it('topes: 520 UMA y $1,405,090 en pesos; activos sin límite de edad', () => {
  const uma = calcularLocal({ modalidad: 'activo', esquema: 'uma', tasa: 4, sueldo_base_mensual: 200000, edad: 70 }, P);
  expect(uma.llego_al_tope).toBe(true);
  expect(uma.monto_credito).toBeCloseTo(P.tope_uma, 2);
  expect(uma.avisos.some(a => a.includes('edad'))).toBe(false);

  const pesos = calcularLocal({ modalidad: 'activo', esquema: 'pesos', tasa: 10, sueldo_base_mensual: 200000 }, P);
  expect(pesos.monto_credito).toBe(1405090);
});

it('sin señal usa los últimos parámetros guardados (los del panel)', async () => {
  await AsyncStorage.clear();
  expect((await leerParametros()).descuento_nomina).toBe(30);

  await guardarParametros({ ...P, descuento_nomina: 25 });
  const p = await leerParametros();
  expect(p.descuento_nomina).toBe(25);
  expect(calcularLocal({ modalidad: 'activo', esquema: 'uma', sueldo_base_mensual: 20000 }, p).pago_maximo_mensual).toBe(5000);
});

it('conyugal INFONAVIT + FOVISSSTE: resta escrituras del crédito INFONAVIT (igual que el servidor)', () => {
  const r = calcularLocal({
    modalidad: 'activo', esquema: 'uma', tasa: 4, plazas: [TALON], subcuenta: 100000,
    conyuge_infonavit_credito: 800000, conyuge_infonavit_subcuenta: 50000,
  }, P);
  expect(r.conyugal).toMatchObject({ escrituras: 40000, infonavit_neto: 760000, porcentaje_escrituras: 5 });
  expect(r.conyugal!.total_creditos).toBeCloseTo(r.monto_credito + 760000, 2);
  expect(r.valor_vivienda).toBeCloseTo(r.monto_credito + 100000 + 760000 + 50000, 2);
});

it('neto total sin desglose por plaza también revisa liquidez (paridad con el servidor)', () => {
  const r = calcularLocal({ modalidad: 'activo', esquema: 'uma', sueldo_base_mensual: 20000, neto_quincenal: 2000 }, P);
  expect(r.liquidez).toMatchObject({ alcanza: false, descuento_quincenal: 3000 });
  expect(r.avisos.join(' ')).toContain('Sin liquidez');
});
