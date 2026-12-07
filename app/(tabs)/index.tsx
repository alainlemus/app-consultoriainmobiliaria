import { APP_VERSION } from '../../src/version';
import React, { useCallback, useEffect, useState } from 'react';
import {
  ScrollView, View, Text, StyleSheet,
  TouchableOpacity, RefreshControl, StatusBar, Image,
  Switch, ActivityIndicator,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import { getEncargosAdmin } from '../../src/services/adminGestoresApi';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Colors, Typography, Spacing, Radius, Shadows } from '../../src/theme';
import Badge, { ESTADO_PROSPECTO_BADGE } from '../../src/components/ui/Badge';
import { getContactos, getExpedientes, getMe, logout } from '../../src/services/api';
import { useAuth } from '../../src/contexts/AuthContext';
import { useRouteTracking } from '../../src/hooks/useRouteTracking';
import AvisoRuta from '../../src/components/AvisoRuta';
import CampanaNotificaciones from '../../src/components/CampanaNotificaciones';
import CambiarInterfaz from '../../src/components/CambiarInterfaz';
import type { User, Contacto } from '../../src/types';

interface Stats {
  totalProspectos:  number;
  totalExpedientes: number;
}

export default function DashboardScreen() {
  const router   = useRouter();
  const insets   = useSafeAreaInsets();
  const { user: authUser, isSuperAdmin, loading: authLoading, refresh: refreshAuth, clearUser } = useAuth();

  const [user,       setUser]       = useState<User | null>(null);
  const [stats,      setStats]      = useState<Stats | null>(null);
  const [recientes,  setRecientes]  = useState<Contacto[]>([]);
  const [loading,    setLoading]    = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Solo asesores (no super_admin, no acreditado)
  // Usar authUser del context (disponible antes que el user local) para no
  // depender del resultado de getMe() al calcular roles en el primer render.
  const rolesActuales = authUser?.roles ?? user?.roles ?? [];
  const isAsesor = !isSuperAdmin && rolesActuales.includes('asesor');
  // El botón de rutas se muestra para super_admin y asesores.
  // Usamos authLoading para no mostrar el botón hasta saber el rol real.
  const mostrarRutas = !authLoading && (isSuperAdmin || isAsesor);
  const [avisoRuta, setAvisoRuta] = useState(false);   // aviso antes de activar la ruta
  // Super admin: encargos a gestores que ya pasaron su fecha (número en el botón «Gestores»)
  const [gestoresVencidos, setGestoresVencidos] = useState(0);
  useFocusEffect(useCallback(() => {
    if (!isSuperAdmin) return;
    getEncargosAdmin({ filtro: 'vencidos' }).then(r => setGestoresVencidos(r.meta.vencidos)).catch(() => {});
  }, [isSuperAdmin]));
  const { estaActivo, pendientes: routePendientes, iniciando, error: routeError, activar, desactivar } = useRouteTracking(isAsesor);

  // Usar el user del AuthContext si está disponible (evita llamar getMe() de nuevo)
  useEffect(() => {
    if (authUser) setUser(authUser);
  }, [authUser]);

  async function load() {
    try {
      const [me, prospectos, expedientes] = await Promise.all([
        getMe(),
        getContactos({ page: 1 }),
        getExpedientes(),
      ]);
      setUser(me);
      setStats({
        totalProspectos:  prospectos.meta.total,
        totalExpedientes: expedientes.meta.total,
      });
      setRecientes(prospectos.data.slice(0, 5));
    } catch {
      // offline
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }

  useEffect(() => { load(); }, []);

  return (
    <View style={styles.root}>
      <StatusBar barStyle="light-content" />

      {/* El estado de conexión/pendientes se muestra una sola vez, en el
          SyncStatusBar global de (tabs)/_layout.tsx — mostrarlo también aquí
          duplicaba el header (uno dorado, uno del layout) y ambos podían
          quedar con contadores desincronizados entre sí. */}

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => { setRefreshing(true); load(); }}
            tintColor={Colors.gold[400]}
          />
        }
        showsVerticalScrollIndicator={false}
      >
        {/* ── Header ── */}
        <View style={[
          styles.headerBg,
          { paddingTop: insets.top + Spacing.base },
        ]}>
          {/* Fila superior: logo+nombre | botón salir */}
          <View style={styles.headerRow}>
            <View style={styles.headerLeft}>
              <Image
                source={require('../../assets/icon.png')}
                style={styles.headerLogo}
                resizeMode="contain"
              />
              <View style={styles.headerTexts}>
                <Text style={styles.headerGreeting}>Bienvenido</Text>
                <Text style={styles.headerName} numberOfLines={1} ellipsizeMode="tail">
                  {user?.name ?? '…'}
                </Text>
              </View>
            </View>
            {/* Campana de notificaciones + botón salir (posición absoluta para nunca encimarse) */}
            <View style={styles.campana}><CampanaNotificaciones tipo="staff" /></View>
            <TouchableOpacity
              style={styles.logoutBtn}
              onPress={async () => {
                await logout();
                clearUser();
                router.replace('/(auth)/login');
              }}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Text style={styles.logoutText}>Salir</Text>
            </TouchableOpacity>
          </View>
          <View style={styles.goldBar} />
          <CambiarInterfaz user={authUser} hacia="gestor" />
        </View>

        <View style={styles.body}>
          {/* Banner super_admin */}
          {isSuperAdmin && (
            <View style={styles.superAdminBanner}>
              <Text style={styles.superAdminBannerText}>
                <Ionicons name="ribbon" size={16} color={Colors.gold[400]} />{' '}Vista de administrador — mostrando datos de todos los asesores
              </Text>
            </View>
          )}
          {/* ── KPI cards ── */}
          <View style={styles.kpiGrid}>
            <KpiCard label="Prospectos"  value={stats?.totalProspectos  ?? '—'} icon="people" accent={Colors.gold[400]} onPress={() => router.push('/(tabs)/prospectos')} />
            <KpiCard label="Expedientes" value={stats?.totalExpedientes ?? '—'} icon="folder" accent={Colors.dark[500]} onPress={() => router.push('/(tabs)/expedientes')} />
          </View>

          {/* ── Acciones rápidas ── */}
          <SectionHeader title="Acciones" />
          <View style={styles.actionsGrid}>
            <ActionTile icon="person-add" label="Nuevo prospecto" onPress={() => router.push('/prospectos/nuevo')} primary />
            <ActionTile icon="calculator" label="Simulador" onPress={() => router.push('/simulador')} />
            {/* Contratos: disponible para todos los asesores y el administrador */}
            {(isSuperAdmin || isAsesor) && (
              <ActionTile icon="document-text" label="Contratos" onPress={() => router.push('/contratos')} />
            )}
            <ActionTile icon="map" label="Mapa"            onPress={() => router.push('/mapa')} />
            <ActionTile icon="qr-code" label="Registrados QR" onPress={() => router.push('/registros-qr')} />
            <ActionTile icon="calendar" label={isSuperAdmin ? 'Mi agenda' : 'Citas'} onPress={() => router.push('/citas')} />
            {isAsesor && (
              <ActionTile icon="car" label="Vehículos" onPress={() => router.push('/vehiculos')} />
            )}
            {isSuperAdmin && (
              <ActionTile icon="briefcase" label="Gestores" badge={gestoresVencidos} onPress={() => router.push('/admin-gestores')} />
            )}
            {mostrarRutas && (
              <ActionTile icon="trail-sign" label="Rutas" onPress={() => router.push('/rutas')} />
            )}
          </View>

          {/* ── Rastreo GPS ── */}
          {isAsesor && (
            <View style={styles.trackingCard}>
              <View style={styles.trackingRow}>
                <View style={styles.trackingInfo}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Ionicons name="navigate" size={18} color={Colors.dark[800]} />
                    <Text style={styles.trackingLabel}>Ruta</Text>
                  </View>
                  <Text style={styles.trackingSub}>
                     {estaActivo
                       ? routePendientes > 0
                         ? `${routePendientes} punto${routePendientes !== 1 ? 's' : ''} pendiente${routePendientes !== 1 ? 's' : ''} de sync`
                         : 'Registrando ruta'
                       : iniciando
                         ? 'Activando...'
                         : 'Captura tu ruta conforme a las ubicaciones registradas'}
                  </Text>
                </View>
                {iniciando ? (
                  <ActivityIndicator color={Colors.gold[400]} size="small" />
                ) : (
                  <Switch
                    value={estaActivo}
                    onValueChange={(val) => val ? setAvisoRuta(true) : desactivar()}
                    trackColor={{ false: Colors.cream[300], true: Colors.gold[400] }}
                    thumbColor={estaActivo ? Colors.dark[800] : Colors.cream[50]}
                  />
                )}
              </View>
              {routeError && estaActivo && (
                <Text style={styles.trackingError}>{routeError}</Text>
              )}
            </View>
          )}

          <AvisoRuta
            visible={avisoRuta}
            onCancelar={() => setAvisoRuta(false)}
            onActivar={() => { setAvisoRuta(false); activar(); }}
          />

          {/* ── Prospectos recientes ── */}
          <SectionHeader title="Recientes" action={{ label: 'Ver todos', onPress: () => router.push('/(tabs)/prospectos') }} />
          <View style={styles.card}>
            {recientes.length === 0 ? (
              <Text style={styles.empty}>Sin prospectos aún.</Text>
            ) : recientes.map((c, i) => (
              <TouchableOpacity
                key={c.id}
                style={[styles.recentRow, i < recientes.length - 1 && styles.divider]}
                onPress={() => router.push(`/prospectos/${c.id}`)}
                activeOpacity={0.75}
              >
                <View style={styles.avatar}>
                  <Text style={styles.avatarLetter}>{(c.nombre?.[0] ?? '?').toUpperCase()}</Text>
                </View>
                 <View style={styles.recentInfo}>
                   <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                     <Text style={styles.recentNombre}>{c.nombre}</Text>
                     {c.estado_prospecto === 'en_tramite' && (
                       <Ionicons name="folder-open" size={16} color={Colors.dark[500]} />
                     )}
                   </View>
                   <Text style={styles.recentSub}>{c.email ?? c.telefono ?? '—'}</Text>
                 </View>
                <Badge
                  label={c.estado_prospecto}
                  variant={ESTADO_PROSPECTO_BADGE[c.estado_prospecto] ?? 'gray'}
                  small
                />
              </TouchableOpacity>
            ))}
          </View>

          <Text style={styles.version}>v{APP_VERSION}</Text>
        </View>
      </ScrollView>
    </View>
  );
}

// ── Helpers ────────────────────────────────────────────────────────────────

function SectionHeader({ title, action }: { title: string; action?: { label: string; onPress: () => void } }) {
  return (
    <View style={sh.row}>
      <Text style={sh.title}>{title}</Text>
      {action && (
        <TouchableOpacity onPress={action.onPress}>
          <Text style={sh.link}>{action.label} →</Text>
        </TouchableOpacity>
      )}
    </View>
  );
}
const sh = StyleSheet.create({
  row:   { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: Spacing.sm, marginTop: Spacing.base },
  title: { fontSize: Typography.fontSize.sm, fontWeight: Typography.fontWeight.bold, color: Colors.dark[500], letterSpacing: 1, textTransform: 'uppercase' },
  link:  { fontSize: Typography.fontSize.sm, color: Colors.gold[500], fontWeight: Typography.fontWeight.semibold },
});

type IconName = React.ComponentProps<typeof Ionicons>['name'];

function KpiCard({ label, value, icon, accent, onPress }: { label: string; value: number | string; icon: IconName; accent: string; onPress?: () => void }) {
  return (
    <TouchableOpacity style={[styles.kpiCard, { borderTopColor: accent }]} onPress={onPress} activeOpacity={0.8}>
      <Ionicons name={icon} size={26} color={accent} style={{ marginBottom: 2 }} />
      <Text style={[styles.kpiValue, { color: accent }]}>{value}</Text>
      <Text style={styles.kpiLabel} numberOfLines={1}>{label}</Text>
    </TouchableOpacity>
  );
}

function ActionTile({ icon, label, onPress, primary, badge }: { icon: IconName; label: string; onPress: () => void; primary?: boolean; badge?: number }) {
  return (
    <TouchableOpacity
      style={[styles.actionTile, primary && styles.actionTilePrimary]}
      onPress={onPress}
      activeOpacity={0.8}
    >
      <Ionicons name={icon} size={30} color={primary ? Colors.gold[400] : Colors.dark[700]} />
      <Text style={[styles.actionLabel, primary && styles.actionLabelPrimary]}>{label}</Text>
      {badge ? (
        <View style={styles.actionBadge} accessibilityLabel={`${badge} vencidos`}>
          <Text style={styles.actionBadgeText}>{badge > 99 ? '99+' : badge}</Text>
        </View>
      ) : null}
    </TouchableOpacity>
  );
}

// ── Estilos ────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  root:   { flex: 1, backgroundColor: Colors.cream[50] },
  scroll: { flex: 1 },

  // Header — layout mejorado para evitar encimamiento
  headerBg: {
    backgroundColor:   Colors.dark[900],
    paddingHorizontal: Spacing.base,
    paddingBottom:     Spacing.xl,
  },
  headerRow: {
    flexDirection:  'row',
    alignItems:     'flex-start',  // align top para que el botón no se mueva con nombres de 2 líneas
    justifyContent: 'space-between',
    gap:            Spacing.sm,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems:    'center',
    gap:           Spacing.sm,
    flex:          1,              // ocupa todo el espacio disponible
    marginRight:   48,             // deja espacio para la campana (40 px, posición absoluta)
  },
  headerTexts: {
    flex: 1,                       // el texto se comprime antes de encimarse con el botón
  },
  headerLogo:     { width: 44, height: 44, borderRadius: Radius.sm, flexShrink: 0 },
  headerGreeting: { fontSize: Typography.fontSize.xs, color: Colors.gold[400], letterSpacing: 2, fontWeight: Typography.fontWeight.semibold, textTransform: 'uppercase' },
  headerName:     { fontSize: Typography.fontSize.lg, fontWeight: Typography.fontWeight.black, color: Colors.cream[50], marginTop: 2 },
  goldBar:        { width: 28, height: 2, backgroundColor: Colors.gold[400], marginTop: Spacing.sm },
  campana: { position: 'absolute', right: 64, top: 0 },
  logoutBtn: {
    borderWidth:       1,
    borderColor:       Colors.dark[600],
    borderRadius:      Radius.sm,
    paddingHorizontal: Spacing.md,
    paddingVertical:   Spacing.sm,
    marginTop:         Spacing.xs,
    flexShrink:        0,          // nunca se comprime
    minWidth:          52,
    alignItems:        'center',
  },
  logoutText: { color: Colors.dark[400], fontSize: Typography.fontSize.sm, fontWeight: Typography.fontWeight.semibold },

  body: { padding: Spacing.base },

  // KPIs — texto de etiqueta más legible
  kpiGrid: { flexDirection: 'row', gap: Spacing.sm, marginBottom: Spacing.xs },
  kpiCard: {
    flex:            1,
    backgroundColor: Colors.white,
    borderRadius:    Radius.base,
    padding:         Spacing.sm,
    alignItems:      'center',
    borderTopWidth:  3,
    borderWidth:     1,
    borderColor:     Colors.cream[200],
    ...Shadows.sm,
  },
  kpiIcon:  { fontSize: Typography.fontSize.lg, marginBottom: 2 },
  kpiValue: { fontSize: Typography.fontSize.xl, fontWeight: Typography.fontWeight.black, marginBottom: 2 },
  kpiLabel: { fontSize: Typography.fontSize.xs, color: Colors.dark[500], textAlign: 'center', letterSpacing: 0.3, textTransform: 'uppercase' },

  // Acciones — tiles más altas para área táctil cómoda
  actionsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm, marginBottom: Spacing.xs },
  actionTile: {
    flexBasis:       '47.5%',
    flexGrow:        1,   // si queda un mosaico solo en la última fila, ocupa todo el ancho
    backgroundColor: Colors.white,
    borderRadius:    Radius.md,
    paddingVertical: Spacing.xl,   // antes lg — más espacio vertical
    alignItems:      'center',
    gap:             Spacing.sm,   // antes xs
    borderWidth:     1,
    borderColor:     Colors.cream[200],
    ...Shadows.sm,
    minHeight:       90,           // área táctil mínima cómoda
  },
  actionBadge: {
    position: 'absolute', top: Spacing.sm, right: Spacing.sm, minWidth: 22, height: 22, borderRadius: 11,
    paddingHorizontal: 6, backgroundColor: Colors.crimson[600], alignItems: 'center', justifyContent: 'center',
  },
  actionBadgeText: { color: Colors.white, fontSize: 12, fontWeight: Typography.fontWeight.bold },
  actionTilePrimary: {
    flexBasis:       '100%',   // la acción principal ocupa todo el ancho
    paddingVertical: Spacing.lg,
    backgroundColor: Colors.dark[900],
    borderColor:     Colors.dark[900],
  },
  actionIcon:         { fontSize: Typography.fontSize['2xl'] },
  actionIconPrimary:  { fontSize: Typography.fontSize['2xl'] },
  actionLabel:        { fontSize: Typography.fontSize.sm, fontWeight: Typography.fontWeight.semibold, color: Colors.dark[700], textAlign: 'center' },
  actionLabelPrimary: { color: Colors.gold[400] },

  // Card genérica
  card: {
    backgroundColor: Colors.white,
    borderRadius:    Radius.md,
    borderWidth:     1,
    borderColor:     Colors.cream[200],
    overflow:        'hidden',
    ...Shadows.sm,
  },

  // Recientes — filas más altas y texto más grande
  recentRow:    { flexDirection: 'row', alignItems: 'center', padding: Spacing.base, gap: Spacing.sm, minHeight: 64 },
  divider:      { borderBottomWidth: 1, borderBottomColor: Colors.cream[200] },
  avatar:       { width: 48, height: 48, borderRadius: 24, backgroundColor: Colors.dark[800], alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  avatarLetter: { color: Colors.gold[400], fontWeight: Typography.fontWeight.bold, fontSize: Typography.fontSize.lg },
  recentInfo:   { flex: 1 },
  recentNombre: { fontSize: Typography.fontSize.base, fontWeight: Typography.fontWeight.semibold, color: Colors.dark[900] },
  recentSub:    { fontSize: Typography.fontSize.sm, color: Colors.dark[400], marginTop: 2 },

  empty: { color: Colors.dark[400], fontSize: Typography.fontSize.base, textAlign: 'center', padding: Spacing.xl },

  // Banner super_admin
  superAdminBanner: {
    backgroundColor: Colors.gold[50],
    borderWidth:     1,
    borderColor:     Colors.gold[300],
    borderRadius:    Radius.md,
    padding:         Spacing.md,
    marginBottom:    Spacing.sm,
    flexDirection:   'row',
    alignItems:      'center',
  },
  superAdminBannerText: {
    fontSize:   Typography.fontSize.sm,
    color:      Colors.gold[700],
    fontWeight: Typography.fontWeight.semibold,
    flex:       1,
  },

  // Tracking GPS
  trackingCard: {
    backgroundColor: Colors.white,
    borderRadius:    Radius.md,
    borderWidth:     1,
    borderColor:     Colors.cream[200],
    padding:         Spacing.md,
    marginTop:       Spacing.sm,
    ...Shadows.sm,
  },
  trackingRow: {
    flexDirection:  'row',
    alignItems:     'center',
    justifyContent: 'space-between',
  },
  trackingInfo: {
    flex: 1,
    marginRight: Spacing.md,
  },
  trackingLabel: {
    fontSize:   Typography.fontSize.base,
    fontWeight: Typography.fontWeight.semibold,
    color:      Colors.dark[800],
  },
  trackingSub: {
    fontSize:   Typography.fontSize.sm,
    color:      Colors.dark[400],
    marginTop:  2,
  },
  trackingError: {
    fontSize:   Typography.fontSize.xs,
    color:      Colors.crimson[500],
    marginTop:  Spacing.xs,
  },

  version: {
    fontSize:  Typography.fontSize.xs,
    color:     Colors.dark[300],
    textAlign: 'center',
    marginTop: Spacing.xl,
  },
});
