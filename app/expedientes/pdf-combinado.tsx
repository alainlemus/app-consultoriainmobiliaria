/**
 * Pantalla: Subir un PDF con varios documentos
 * Ruta: /expedientes/pdf-combinado?expedienteId=X
 *
 * 1. El asesor elige el PDF con todos los documentos del cliente.
 * 2. El servidor lee cada página (por su contenido, no por el orden), hace una
 *    miniatura por página y propone documentos (acta, INE, talones…).
 * 3. El asesor revisa las miniaturas: cambia el tipo, mueve o descarta páginas
 *    y asigna las que no se reconocieron. Nada se guarda hasta que confirma.
 * 4. Al confirmar, el servidor crea un PDF por documento en el checklist.
 */
import { Ionicons } from '@expo/vector-icons';
import * as DocumentPicker from 'expo-document-picker';
import { router, useLocalSearchParams } from 'expo-router';
import React, { useState } from 'react';
import {
  ActivityIndicator, Alert, Image, Modal, Pressable, ScrollView, StyleSheet, Text, TouchableOpacity, View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  analizarPdfCombinado, confirmarPdfCombinado, type AnalisisPdfCombinado,
} from '../../src/services/api';
import { Colors, Radius, Spacing, Typography } from '../../src/theme';

type Paso = 'elegir' | 'analizando' | 'revisar' | 'guardando';

interface Grupo {
  clave:          string;
  tipo_documento: string;
  seccion:        string;
  otra_persona:   boolean;
}

/** Página → clave del grupo, null (sin asignar) o 'descartada'. */
type Asignacion = Record<number, string | null>;
const DESCARTADA = 'descartada';

export default function PdfCombinadoScreen() {
  const insets = useSafeAreaInsets();
  const { expedienteId } = useLocalSearchParams<{ expedienteId: string }>();
  const expId = Number(expedienteId);

  const [paso, setPaso]             = useState<Paso>('elegir');
  const [analisis, setAnalisis]     = useState<AnalisisPdfCombinado | null>(null);
  const [grupos, setGrupos]         = useState<Grupo[]>([]);
  const [asignacion, setAsignacion] = useState<Asignacion>({});
  const [paginaAbierta, setPaginaAbierta] = useState<number | null>(null);
  const [grupoATipo, setGrupoATipo] = useState<string | null>(null);

  // ── 1. Elegir y analizar ────────────────────────────────────────────────────
  const elegirPdf = async () => {
    const r = await DocumentPicker.getDocumentAsync({ type: 'application/pdf', copyToCacheDirectory: true });
    if (r.canceled || !r.assets?.[0]) return;
    const archivo = r.assets[0];
    if (archivo.size && archivo.size > 50 * 1024 * 1024) {
      Alert.alert('PDF muy pesado', 'El PDF pesa más de 50 MB. Divídelo en dos e inténtalo de nuevo.');
      return;
    }

    setPaso('analizando');
    try {
      const a = await analizarPdfCombinado(expId, archivo.uri, archivo.name);
      const gs: Grupo[] = a.grupos.map((g, i) => ({ clave: `g${i}`, tipo_documento: g.tipo_documento, seccion: g.seccion, otra_persona: g.otra_persona }));
      const asig: Asignacion = {};
      a.paginas.forEach(p => { asig[p.numero] = null; });
      a.grupos.forEach((g, i) => g.paginas.forEach(n => { asig[n] = `g${i}`; }));
      setAnalisis(a);
      setGrupos(gs);
      setAsignacion(asig);
      setPaso('revisar');
    } catch (e) {
      setPaso('elegir');
      Alert.alert('No se pudo leer el PDF', e instanceof Error ? e.message : 'Inténtalo de nuevo.');
    }
  };

  // ── Derivados ───────────────────────────────────────────────────────────────
  const paginasDe = (clave: string | null) =>
    Object.entries(asignacion).filter(([, c]) => c === clave).map(([n]) => Number(n)).sort((a, b) => a - b);

  const sinAsignar  = paginasDe(null);
  const descartadas = paginasDe(DESCARTADA);
  const gruposConPaginas = grupos.filter(g => paginasDe(g.clave).length > 0);
  const miniatura = (n: number) => analisis?.paginas.find(p => p.numero === n)?.miniatura_url;

  // ── Acciones de revisión ────────────────────────────────────────────────────
  const asignar = (pagina: number, clave: string | null) => {
    setAsignacion(prev => ({ ...prev, [pagina]: clave }));
    setPaginaAbierta(null);
  };

  /** Crea un documento nuevo con ese tipo (o reutiliza el que ya lo tenga) y le pone la página. */
  const asignarANuevo = (pagina: number, nombre: string, seccion: string) => {
    const existente = grupos.find(g => g.tipo_documento === nombre && !g.otra_persona);
    if (existente) return asignar(pagina, existente.clave);
    const clave = `n${Date.now()}`;
    setGrupos(prev => [...prev, { clave, tipo_documento: nombre, seccion, otra_persona: false }]);
    asignar(pagina, clave);
  };

  const cambiarTipo = (clave: string, nombre: string, seccion: string) => {
    setGrupos(prev => prev.map(g => (g.clave === clave ? { ...g, tipo_documento: nombre, seccion } : g)));
    setGrupoATipo(null);
  };

  // ── 4. Confirmar ────────────────────────────────────────────────────────────
  const guardar = async () => {
    const payload = gruposConPaginas.map(g => ({ tipo_documento: g.tipo_documento, seccion: g.seccion, paginas: paginasDe(g.clave) }));
    if (payload.length === 0) {
      Alert.alert('Nada que guardar', 'Asigna al menos una página a un documento.');
      return;
    }

    const enviar = async () => {
      setPaso('guardando');
      try {
        const r = await confirmarPdfCombinado(expId, analisis!.id, payload);
        Alert.alert('Listo', `${r.message} La administración ya fue avisada para revisarlos.`, [{ text: 'OK', onPress: () => router.back() }]);
      } catch (e) {
        setPaso('revisar');
        Alert.alert('No se pudo guardar', e instanceof Error ? e.message : 'Inténtalo de nuevo.');
      }
    };

    if (sinAsignar.length > 0) {
      Alert.alert(
        'Páginas sin asignar',
        `${sinAsignar.length === 1 ? 'La página ' : 'Las páginas '}${sinAsignar.join(', ')} no se ${sinAsignar.length === 1 ? 'guardará' : 'guardarán'}. ¿Continuar?`,
        [{ text: 'Revisar', style: 'cancel' }, { text: 'Guardar así', onPress: enviar }],
      );
      return;
    }
    enviar();
  };

  // ── Render ──────────────────────────────────────────────────────────────────
  const barra = (
    <View style={[s.topBar, { paddingTop: insets.top + 8 }]}>
      <TouchableOpacity onPress={() => router.back()} style={s.backBtn} disabled={paso === 'analizando' || paso === 'guardando'}>
        <Ionicons name="arrow-back" size={22} color={Colors.dark[700]} />
      </TouchableOpacity>
      <Text style={s.topTitle}>{paso === 'revisar' ? 'Revisa los documentos' : 'PDF con varios documentos'}</Text>
      <View style={{ width: 40 }} />
    </View>
  );

  if (paso === 'elegir') {
    return (
      <View style={s.screen}>
        {barra}
        <ScrollView contentContainerStyle={s.body}>
          <View style={s.intro}>
            <Ionicons name="documents" size={44} color={Colors.gold[400]} />
            <Text style={s.introTitulo}>Sube el PDF con todos los documentos del cliente</Text>
            <Text style={s.introTexto}>
              Separamos el PDF por documento (acta, INE, CURP, constancia del SAT, talones, comprobante de domicilio…)
              aunque vengan en cualquier orden. Antes de guardar verás cada página en miniatura para confirmar.
            </Text>
          </View>
          <TouchableOpacity style={s.btnOro} activeOpacity={0.85} onPress={elegirPdf}>
            <Ionicons name="folder-open" size={22} color={Colors.dark[900]} />
            <Text style={s.btnOroText}>Elegir PDF</Text>
          </TouchableOpacity>
          <Text style={s.nota}>Hasta 50 MB y 80 páginas. Si una página no se reconoce, tú eliges qué documento es.</Text>
        </ScrollView>
      </View>
    );
  }

  if (paso === 'analizando' || paso === 'guardando') {
    return (
      <View style={s.screen}>
        {barra}
        <View style={s.centrado}>
          <ActivityIndicator size="large" color={Colors.gold[400]} />
          <Text style={s.cargandoTitulo}>{paso === 'analizando' ? 'Leyendo el PDF…' : 'Guardando documentos…'}</Text>
          <Text style={s.cargandoSub}>{paso === 'analizando' ? 'Revisamos página por página. Puede tardar hasta un minuto.' : 'Creando un archivo por documento.'}</Text>
        </View>
      </View>
    );
  }

  // paso === 'revisar'
  const opciones = analisis?.opciones ?? [];
  const pagina   = paginaAbierta;

  return (
    <View style={s.screen}>
      {barra}
      <ScrollView contentContainerStyle={[s.body, { paddingBottom: 120 }]}>
        <Text style={s.resumen}>
          Encontramos {gruposConPaginas.length} {gruposConPaginas.length === 1 ? 'documento' : 'documentos'} en {analisis?.total_paginas} páginas.
          Toca una página para moverla, descartarla o verla más grande.
        </Text>

        {sinAsignar.length > 0 && (
          <View style={[s.card, s.cardAviso]}>
            <View style={s.cardCab}>
              <Ionicons name="help-circle" size={22} color={Colors.gold[700]} />
              <Text style={[s.cardTitulo, { color: Colors.gold[700] }]}>Sin identificar ({sinAsignar.length})</Text>
            </View>
            <Text style={s.cardSub}>Toca cada página y elige qué documento es.</Text>
            <FilaMiniaturas paginas={sinAsignar} miniatura={miniatura} onPress={setPaginaAbierta} />
          </View>
        )}

        {gruposConPaginas.map(g => (
          <View key={g.clave} style={s.card}>
            <View style={s.cardCab}>
              <Ionicons name="document-text" size={20} color={Colors.dark[700]} />
              <Text style={s.cardTitulo} numberOfLines={2}>{g.tipo_documento}</Text>
            </View>
            {g.otra_persona && (
              <View style={s.badgeOtra}>
                <Ionicons name="people" size={14} color={Colors.gold[700]} />
                <Text style={s.badgeOtraText}>Parece de otra persona (cónyuge u otro). Revísalo.</Text>
              </View>
            )}
            <Text style={s.cardSub}>{paginasDe(g.clave).length === 1 ? 'Página' : 'Páginas'} {paginasDe(g.clave).join(', ')}</Text>
            <FilaMiniaturas paginas={paginasDe(g.clave)} miniatura={miniatura} onPress={setPaginaAbierta} />
            <TouchableOpacity style={s.linkBtn} onPress={() => setGrupoATipo(g.clave)}>
              <Ionicons name="swap-horizontal" size={16} color={Colors.gold[700]} />
              <Text style={s.linkText}>Cambiar tipo de documento</Text>
            </TouchableOpacity>
          </View>
        ))}

        {descartadas.length > 0 && (
          <View style={[s.card, { opacity: 0.7 }]}>
            <View style={s.cardCab}>
              <Ionicons name="trash" size={20} color={Colors.dark[500]} />
              <Text style={s.cardTitulo}>No se guardan ({descartadas.length})</Text>
            </View>
            <FilaMiniaturas paginas={descartadas} miniatura={miniatura} onPress={setPaginaAbierta} />
          </View>
        )}
      </ScrollView>

      <View style={[s.pie, { paddingBottom: insets.bottom + Spacing.md }]}>
        <TouchableOpacity style={s.btnOro} activeOpacity={0.85} onPress={guardar}>
          <Ionicons name="checkmark-circle" size={22} color={Colors.dark[900]} />
          <Text style={s.btnOroText}>
            Guardar {gruposConPaginas.length} {gruposConPaginas.length === 1 ? 'documento' : 'documentos'}
          </Text>
        </TouchableOpacity>
      </View>

      {/* Página ampliada: a qué documento va */}
      <Modal visible={pagina !== null} transparent animationType="slide" onRequestClose={() => setPaginaAbierta(null)}>
        <Pressable style={s.modalFondo} onPress={() => setPaginaAbierta(null)}>
          <Pressable style={[s.modal, { paddingBottom: insets.bottom + Spacing.md }]} onPress={() => {}}>
            {pagina !== null && (
              <>
                <Text style={s.modalTitulo}>Página {pagina}</Text>
                <Image source={{ uri: miniatura(pagina) }} style={s.modalImg} resizeMode="contain" />
                <ScrollView style={{ maxHeight: 260 }}>
                  <Text style={s.modalSeccion}>Moverla a</Text>
                  {gruposConPaginas.map(g => (
                    <OpcionFila key={g.clave} texto={g.tipo_documento} activa={asignacion[pagina] === g.clave} onPress={() => asignar(pagina, g.clave)} />
                  ))}
                  <Text style={s.modalSeccion}>Otro documento</Text>
                  {opciones
                    .filter(o => !gruposConPaginas.some(g => g.tipo_documento === o.nombre))
                    .map(o => <OpcionFila key={`${o.seccion}|${o.nombre}`} texto={o.nombre} onPress={() => asignarANuevo(pagina, o.nombre, o.seccion)} />)}
                  <OpcionFila texto="Otro" onPress={() => asignarANuevo(pagina, 'Otro', 'acreditado')} />
                </ScrollView>
                {asignacion[pagina] === DESCARTADA ? (
                  <TouchableOpacity style={s.btnClaro} onPress={() => asignar(pagina, null)}>
                    <Text style={s.btnClaroText}>Volver a «sin identificar»</Text>
                  </TouchableOpacity>
                ) : (
                  <TouchableOpacity style={s.btnClaro} onPress={() => asignar(pagina, DESCARTADA)}>
                    <Ionicons name="trash-outline" size={18} color={Colors.dark[700]} />
                    <Text style={s.btnClaroText}>No guardar esta página</Text>
                  </TouchableOpacity>
                )}
              </>
            )}
          </Pressable>
        </Pressable>
      </Modal>

      {/* Cambiar el tipo de un documento */}
      <Modal visible={grupoATipo !== null} transparent animationType="slide" onRequestClose={() => setGrupoATipo(null)}>
        <Pressable style={s.modalFondo} onPress={() => setGrupoATipo(null)}>
          <Pressable style={[s.modal, { paddingBottom: insets.bottom + Spacing.md }]} onPress={() => {}}>
            <Text style={s.modalTitulo}>¿Qué documento es?</Text>
            <ScrollView style={{ maxHeight: 420 }}>
              {opciones.map(o => (
                <OpcionFila
                  key={`${o.seccion}|${o.nombre}`}
                  texto={o.nombre}
                  activa={grupos.find(g => g.clave === grupoATipo)?.tipo_documento === o.nombre}
                  onPress={() => grupoATipo && cambiarTipo(grupoATipo, o.nombre, o.seccion)}
                />
              ))}
              <OpcionFila texto="Otro" onPress={() => grupoATipo && cambiarTipo(grupoATipo, 'Otro', 'acreditado')} />
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

function FilaMiniaturas({ paginas, miniatura, onPress }: { paginas: number[]; miniatura: (n: number) => string | undefined; onPress: (n: number) => void }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.miniFila}>
      {paginas.map(n => (
        <TouchableOpacity key={n} onPress={() => onPress(n)} activeOpacity={0.8} accessibilityLabel={`Página ${n}`}>
          <Image source={{ uri: miniatura(n) }} style={s.mini} resizeMode="cover" />
          <Text style={s.miniNum}>{n}</Text>
        </TouchableOpacity>
      ))}
    </ScrollView>
  );
}

function OpcionFila({ texto, activa, onPress }: { texto: string; activa?: boolean; onPress: () => void }) {
  return (
    <TouchableOpacity style={[s.opcion, activa && s.opcionActiva]} onPress={onPress} activeOpacity={0.8}>
      <Text style={[s.opcionText, activa && s.opcionTextActiva]} numberOfLines={2}>{texto}</Text>
      {activa && <Ionicons name="checkmark" size={18} color={Colors.gold[400]} />}
    </TouchableOpacity>
  );
}

const s = StyleSheet.create({
  screen:   { flex: 1, backgroundColor: Colors.cream[50] },
  topBar: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: Spacing.base, paddingBottom: Spacing.md,
    backgroundColor: Colors.white, borderBottomWidth: 1, borderBottomColor: Colors.cream[300],
  },
  backBtn:  { width: 40, height: 40, justifyContent: 'center' },
  topTitle: { fontSize: Typography.fontSize.base, fontWeight: Typography.fontWeight.semibold, color: Colors.dark[900] },
  body:     { padding: Spacing.base },

  intro:       { alignItems: 'center', gap: Spacing.sm, paddingVertical: Spacing.xl },
  introTitulo: { fontSize: Typography.fontSize.lg, fontWeight: Typography.fontWeight.bold, color: Colors.dark[900], textAlign: 'center' },
  introTexto:  { fontSize: Typography.fontSize.base, color: Colors.dark[600], textAlign: 'center', lineHeight: 22 },
  nota:        { fontSize: Typography.fontSize.sm, color: Colors.dark[500], textAlign: 'center', marginTop: Spacing.md },

  btnOro:     { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.sm, backgroundColor: Colors.gold[400], borderRadius: Radius.md, paddingVertical: Spacing.md, minHeight: 52 },
  btnOroText: { fontSize: Typography.fontSize.base, fontWeight: Typography.fontWeight.bold, color: Colors.dark[900] },
  btnClaro:     { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.xs, borderRadius: Radius.md, borderWidth: 1, borderColor: Colors.cream[300], paddingVertical: Spacing.md, marginTop: Spacing.md },
  btnClaroText: { fontSize: Typography.fontSize.base, color: Colors.dark[700], fontWeight: Typography.fontWeight.semibold },

  centrado:       { flex: 1, alignItems: 'center', justifyContent: 'center', gap: Spacing.sm, padding: Spacing.xl },
  cargandoTitulo: { fontSize: Typography.fontSize.lg, fontWeight: Typography.fontWeight.semibold, color: Colors.dark[900], marginTop: Spacing.md },
  cargandoSub:    { fontSize: Typography.fontSize.sm, color: Colors.dark[500], textAlign: 'center' },

  resumen:   { fontSize: Typography.fontSize.sm, color: Colors.dark[600], marginBottom: Spacing.md, lineHeight: 20 },
  card:      { backgroundColor: Colors.white, borderRadius: Radius.md, borderWidth: 1, borderColor: Colors.cream[300], padding: Spacing.base, marginBottom: Spacing.md },
  cardAviso: { backgroundColor: Colors.gold[50], borderColor: Colors.gold[400], borderWidth: 1.5 },
  cardCab:   { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  cardTitulo: { flex: 1, fontSize: Typography.fontSize.base, fontWeight: Typography.fontWeight.bold, color: Colors.dark[900] },
  cardSub:   { fontSize: Typography.fontSize.xs, color: Colors.dark[500], marginTop: 4 },
  badgeOtra: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: Colors.gold[50], borderRadius: Radius.sm, paddingVertical: 4, paddingHorizontal: Spacing.sm, marginTop: Spacing.sm },
  badgeOtraText: { flex: 1, fontSize: Typography.fontSize.xs, color: Colors.gold[700] },
  linkBtn:   { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: Spacing.sm, alignSelf: 'flex-start', paddingVertical: 6 },
  linkText:  { fontSize: Typography.fontSize.sm, color: Colors.gold[700], fontWeight: Typography.fontWeight.semibold },

  miniFila: { gap: Spacing.sm, paddingTop: Spacing.sm },
  mini:     { width: 72, height: 96, borderRadius: Radius.sm, borderWidth: 1, borderColor: Colors.cream[300], backgroundColor: Colors.cream[100] },
  miniNum:  { textAlign: 'center', fontSize: Typography.fontSize.xs, color: Colors.dark[500], marginTop: 2 },

  pie: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: Spacing.base, paddingTop: Spacing.md, backgroundColor: Colors.white, borderTopWidth: 1, borderTopColor: Colors.cream[300] },

  modalFondo:   { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  modal:        { backgroundColor: Colors.white, borderTopLeftRadius: Radius.lg, borderTopRightRadius: Radius.lg, padding: Spacing.base, maxHeight: '92%' },
  modalTitulo:  { fontSize: Typography.fontSize.lg, fontWeight: Typography.fontWeight.bold, color: Colors.dark[900], marginBottom: Spacing.sm },
  modalImg:     { width: '100%', height: 300, backgroundColor: Colors.cream[100], borderRadius: Radius.sm, marginBottom: Spacing.sm },
  modalSeccion: { fontSize: Typography.fontSize.xs, fontWeight: Typography.fontWeight.bold, color: Colors.dark[500], textTransform: 'uppercase', marginTop: Spacing.sm, marginBottom: 4 },
  opcion:       { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: Spacing.md, paddingHorizontal: Spacing.sm, borderBottomWidth: 1, borderBottomColor: Colors.cream[200], minHeight: 48 },
  opcionActiva: { backgroundColor: Colors.dark[900], borderRadius: Radius.sm },
  opcionText:   { flex: 1, fontSize: Typography.fontSize.base, color: Colors.dark[800] },
  opcionTextActiva: { color: Colors.gold[400], fontWeight: Typography.fontWeight.semibold },
});
