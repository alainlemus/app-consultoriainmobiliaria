/**
 * Simulador FOVISSSTE dentro del teléfono: la MISMA fórmula que el servidor
 * (App\Services\Simulador\CalculadoraFovissste), para que funcione sin internet o
 * con 2G/3G. Los parámetros (descuentos, topes, tasas, UMA) se editan en el panel y
 * la app los guarda cada vez que tiene señal; sin señal usa la última copia.
 *
 * Reglas confirmadas por la SOFOM: sueldo base = 5 seguros ISSSTE del talón ÷ 0.10625
 * (se suman las plazas activas); descuento 30 % del sueldo base en cada plaza (dos
 * descuentos quincenales) y el neto debe alcanzar (liquidez); la dependencia aporta
 * 5 % más, que también abona al crédito; pensionados 20 % y 20 años; sin límite de
 * edad para activos; la subcuenta se suma al crédito.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { EntradaSimulador, ResultadoSimulador, SegurosPlaza } from '../types';

export interface ParametrosFovissste {
  descuento_nomina:  number;   // %
  aportacion:        number;   // %
  descuento_pension: number;   // %
  plazo_maximo:      number;
  plazo_pensionados: number;
  uma_mensual:       number;
  tope_uma:          number;   // pesos (tope en UMA × UMA mensual)
  tope_pesos:        number;
  tope_pensionados?: number;   // pesos
  infonavit_escrituras?: number; // % del crédito INFONAVIT del cónyuge que se va a escrituras
  tasas:     Record<'uma' | 'pesos', { min: number; max: number; default: number }>;
  programas: Record<string, { label: string; tasa: { min: number; max: number; default: number } | null }>;
}

/** Valores de respaldo si la app nunca ha tenido señal (2026). */
export const PARAMETROS_POR_DEFECTO: ParametrosFovissste = {
  descuento_nomina: 30, aportacion: 5, descuento_pension: 20,
  plazo_maximo: 30, plazo_pensionados: 20,
  uma_mensual: 3566.22, tope_uma: 1854434.4, tope_pesos: 1405090, tope_pensionados: 891555, infonavit_escrituras: 5,
  tasas: { uma: { min: 2, max: 6, default: 4 }, pesos: { min: 8, max: 11, default: 10 } },
  programas: {
    general: { label: 'General', tasa: null },
    mujeres: { label: 'FOVISSSTE Mujeres', tasa: { min: 2, max: 3.5, default: 3.5 } },
  },
};

const CLAVE = 'simulador_parametros_v1';

export async function guardarParametros(p: Partial<ParametrosFovissste>): Promise<void> {
  await AsyncStorage.setItem(CLAVE, JSON.stringify(p)).catch(() => {});
}

export async function leerParametros(): Promise<ParametrosFovissste> {
  try {
    const guardado = await AsyncStorage.getItem(CLAVE);
    if (guardado) return { ...PARAMETROS_POR_DEFECTO, ...JSON.parse(guardado) };
  } catch { /* sin copia: valores de respaldo */ }
  return PARAMETROS_POR_DEFECTO;
}

/** Concepto → porcentaje del sueldo base (talón ISSSTE). */
export const SEGUROS_PORCENTAJE: Record<Exclude<keyof SegurosPlaza, 'neto'>, number> = {
  retiro: 6.125, salud_activo: 2.75, salud_pensionados: 0.625, invalidez: 0.625, servicios: 0.5,
};
export const FACTOR_SEGUROS = 0.10625;

const r2 = (n: number) => Math.round(n * 100) / 100;
const pesos = (n: number) => `$${n.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function sueldoBaseDePlaza(s: Partial<SegurosPlaza>) {
  let suma = 0;
  const bases: number[] = [];
  (Object.keys(SEGUROS_PORCENTAJE) as (keyof typeof SEGUROS_PORCENTAJE)[]).forEach(k => {
    const v = Number(s[k] ?? 0) || 0;
    suma += v;
    if (v > 0) bases.push(v / (SEGUROS_PORCENTAJE[k] / 100));
  });
  const revisar = bases.length >= 2 && (Math.max(...bases) - Math.min(...bases)) > Math.max(...bases) * 0.02;
  return { sueldo_base_quincenal: r2(suma / FACTOR_SEGUROS), suma_seguros: r2(suma), revisar };
}

export function calcularLocal(d: EntradaSimulador, p: ParametrosFovissste): ResultadoSimulador {
  const modalidad = d.modalidad;
  const esquema   = d.esquema;
  const programa  = d.programa && p.programas[d.programa] ? d.programa : 'general';
  const rango     = (esquema === 'uma' ? p.programas[programa]?.tasa : null) ?? p.tasas[esquema];
  const subcuenta = Math.max(0, Number(d.subcuenta ?? 0) || 0);
  const tasa      = d.tasa != null ? Number(d.tasa) : rango.default;
  const plazoMax  = modalidad === 'pensionado' ? p.plazo_pensionados : p.plazo_maximo;
  const plazo     = Math.max(1, Math.min(plazoMax, Math.trunc(Number(d.plazo ?? plazoMax) || plazoMax)));
  const avisos: string[] = [];

  const plazas: ResultadoSimulador['plazas'] = [];
  let ingresoMensual: number, descuentoMes: number, aportacionMes: number;
  if (modalidad === 'pensionado') {
    ingresoMensual = Math.max(0, Number(d.pension_mensual ?? 0) || 0);
    descuentoMes   = ingresoMensual * p.descuento_pension / 100;
    aportacionMes  = 0;
  } else {
    (d.plazas ?? []).forEach((s, i) => {
      const base = sueldoBaseDePlaza(s);
      const neto = s.neto != null && !Number.isNaN(Number(s.neto)) ? Number(s.neto) : null;
      const desc = base.sueldo_base_quincenal * p.descuento_nomina / 100;
      plazas.push({ plaza: i + 1, ...base, descuento_quincenal: r2(desc), neto_quincenal: neto, alcanza: neto == null ? null : neto >= desc });
    });
    const quincenal = plazas.reduce((a, pl) => a + pl.sueldo_base_quincenal, 0);
    ingresoMensual = quincenal > 0 ? quincenal * 2 : Math.max(0, Number(d.sueldo_base_mensual ?? 0) || 0);
    descuentoMes   = ingresoMensual * p.descuento_nomina / 100;
    aportacionMes  = ingresoMensual * p.aportacion / 100;
    if (plazas.some(pl => pl.revisar)) avisos.push('Los importes de los seguros de alguna plaza no cuadran entre sí. Revisa que estén bien capturados.');
  }
  const pagoMaximo = descuentoMes + aportacionMes;

  if (tasa < rango.min || tasa > rango.max) {
    avisos.push(`La tasa ${programa === 'mujeres' ? 'de FOVISSSTE Mujeres' : `oficial para crédito en ${esquema === 'uma' ? 'UMA' : 'pesos'}`} va de ${rango.min} % a ${rango.max} %.`);
  }
  if (modalidad === 'pensionado' && d.edad != null && (d.edad < 47 || d.edad > 74)) avisos.push('El crédito para pensionados es de 47 a 74 años.');

  let liquidez: ResultadoSimulador['liquidez'] = null;
  const conNeto = plazas.filter(pl => pl.neto_quincenal != null);
  if (modalidad === 'activo' && !conNeto.length && d.neto_quincenal != null) {
    // Neto total sin desglose por plaza (igual que el servidor)
    const netoG = Number(d.neto_quincenal);
    const desc = descuentoMes / 2;
    liquidez = { neto_quincenal: r2(netoG), descuento_quincenal: r2(desc), le_queda: r2(netoG - desc), alcanza: netoG >= desc };
    if (!liquidez.alcanza) avisos.push(`Sin liquidez: su neto por quincena (${pesos(netoG)}) no alcanza para el descuento de ${pesos(desc)}. Revisa sus préstamos o descuentos vigentes.`);
  }
  if (modalidad === 'activo' && conNeto.length) {
    conNeto.filter(pl => pl.alcanza === false).forEach(pl => avisos.push(
      `Sin liquidez${plazas.length > 1 ? ` en la plaza ${pl.plaza}` : ''}: su neto por quincena (${pesos(pl.neto_quincenal!)}) no alcanza para el descuento de ${pesos(pl.descuento_quincenal)}. Revisa sus préstamos o descuentos vigentes.`,
    ));
    const neto = conNeto.reduce((a, pl) => a + (pl.neto_quincenal ?? 0), 0);
    const desc = conNeto.reduce((a, pl) => a + pl.descuento_quincenal, 0);
    liquidez = { neto_quincenal: r2(neto), descuento_quincenal: r2(desc), le_queda: r2(neto - desc), alcanza: conNeto.every(pl => pl.alcanza) };
  }

  const i = tasa / 100 / 12;
  const n = plazo * 12;
  const montoCapacidad = i > 0 ? pagoMaximo * (1 - (1 + i) ** -n) / i : pagoMaximo * n;
  const tope = modalidad === 'pensionado' ? (p.tope_pensionados ?? 250 * p.uma_mensual) : esquema === 'pesos' ? p.tope_pesos : p.tope_uma;
  const credito   = Math.min(montoCapacidad, tope);

  // Conyugal INFONAVIT + FOVISSSTE: FOVISSSTE presta el 100 %; del crédito INFONAVIT del cónyuge
  // se toma una parte para escrituras (SOFOM)
  let conyugal: ResultadoSimulador['conyugal'] = null;
  const infCredito = Number(d.conyuge_infonavit_credito ?? 0) || 0;
  if (modalidad === 'activo' && infCredito > 0) {
    const pct = Math.min(100, p.infonavit_escrituras ?? 5);
    const escrituras = infCredito * pct / 100;
    const neto = infCredito - escrituras;
    conyugal = {
      infonavit_credito: r2(infCredito), porcentaje_escrituras: pct, escrituras: r2(escrituras), infonavit_neto: r2(neto),
      infonavit_subcuenta: r2(Math.max(0, Number(d.conyuge_infonavit_subcuenta ?? 0) || 0)), total_creditos: r2(credito + neto),
    };
  }
  const pagoTotal = i > 0 ? credito * i / (1 - (1 + i) ** -n) : credito / n;
  const mensualidad = pagoMaximo > 0 ? pagoTotal * (descuentoMes / pagoMaximo) : 0;
  if (montoCapacidad > tope) avisos.push('El crédito llegó al tope máximo; el descuento real será menor.');

  const notas = [
    'Monto estimado: el oficial lo da FOVISSSTE al inscribir al trabajador (sube la captura en el prospecto).',
    modalidad === 'pensionado'
      ? `Descuento: ${p.descuento_pension} % de la pensión.`
      : `Descuento: ${p.descuento_nomina} % del sueldo base${plazas.length > 1 ? ' en cada plaza' : ''}, en dos descuentos quincenales de ${pesos(descuentoMes / 2)}. La dependencia aporta además el ${p.aportacion} % (${pesos(aportacionMes)} al mes), que también abona al crédito.`,
    ...(liquidez?.alcanza ? [`Liquidez: le alcanza; después del descuento le quedan ${pesos(liquidez.le_queda)} por quincena.`] : []),
    modalidad === 'pensionado'
      ? `Pensionados: crédito a ${plazo} años.`
      : `Plazo de hasta ${plazo} años, pero como el crédito está en UMAs (se actualizan cada febrero) normalmente se termina de pagar en 15 a 18 años; los abonos a capital lo acortan.`,
    'La subcuenta de vivienda (estado de cuenta AFORE o PENSIONISSSTE) se suma al crédito.',
    ...(conyugal ? [`Conyugal INFONAVIT + FOVISSSTE: FOVISSSTE presta el 100 %; del crédito INFONAVIT del cónyuge se toma el ${conyugal.porcentaje_escrituras} % (${pesos(conyugal.escrituras)}) para escrituras. El monto INFONAVIT sale de su precalificación en Mi Cuenta Infonavit.`] : []),
    'Gastos aparte: escrituras, avalúo y la comisión de la SOFOM los paga el cliente; FOVISSSTE no los presta.',
  ];

  return {
    modalidad, esquema, programa, plazas,
    sueldo_base_quincenal: r2(ingresoMensual / 2),
    sueldo_base_mensual:   r2(ingresoMensual),
    porcentaje_pago:       modalidad === 'pensionado' ? p.descuento_pension : p.descuento_nomina,
    pago_maximo_mensual:   r2(descuentoMes),
    pago_maximo_quincenal: r2(descuentoMes / 2),
    aportacion_dependencia_mensual: r2(aportacionMes),
    amortizacion_mensual:  r2(pagoMaximo),
    liquidez,
    tasa_anual:  tasa,
    plazo_anios: plazo,
    monto_por_capacidad: r2(montoCapacidad),
    tope:            r2(tope),
    llego_al_tope:   montoCapacidad > tope,
    monto_credito:   r2(credito),
    subcuenta:       r2(subcuenta),
    conyugal,
    valor_vivienda:  r2(credito + subcuenta + (conyugal ? conyugal.infonavit_neto + conyugal.infonavit_subcuenta : 0)),
    mensualidad:     r2(mensualidad),
    avisos, notas,
  };
}
