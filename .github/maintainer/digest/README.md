# Resumen diario privado de iCloud MCP

Desde la raíz de una copia de confianza, con Node 24 o superior y GitHub CLI autenticada para leer incidencias, PR y Actions de MrGo2/icloud-mcp, ejecuta las comprobaciones locales.

```sh
node --test .github/maintainer/digest/main.test.mjs
node .github/maintainer/digest/main.mjs --dry-run
```

Sin argumentos también simula. Solo imprime fecha, recuentos de registros consultados y fuentes incompletas. El recuento de asuntos incluye todo el histórico consultado. GitHub solo recibe consultas GET. El parte usa números, enlaces construidos localmente, estados y fechas. Omite títulos, cuerpos, nombres, logs y datos del laboratorio privado.

En modo manual el parte cubre las últimas 24 horas hasta el arranque del proceso. Con `--scheduled` cubre desde las 09:00 de Madrid del día anterior al último vencimiento hasta las 09:00 de ese vencimiento. El fichero lleva la fecha del vencimiento final. El intervalo incluye el inicio y excluye el final. Dura 23 horas al adelantar el reloj en marzo, 25 al atrasarlo en octubre y 24 el resto del año. Así, dos partes consecutivos cubren todo el periodo sin solaparse.

Para incluir comentarios actualizados justo al inicio, se consulta GitHub con `since` un segundo antes y se filtra el intervalo exacto localmente. Los estados de los asuntos abiertos reflejan el momento de la consulta. Se incluyen asuntos actualizados, comentarios externos de conversación y de revisión actualizados, y ejecuciones creadas en ese intervalo. Se considera externa la autoría de usuarios humanos distintos del propietario. No se incluyen reseñas generales de PR, commits independientes ni reejecuciones de runs creados antes de la ventana. Los asuntos abiertos aparecen una sola vez en pendientes, con su actividad reciente y autoría externa cuando corresponda. Son candidatos a revisión, sin inferir que estén autorizados. Se enlazan los tres primeros éxitos de Actions y todos los fallos.

Se leen páginas de 100 registros, hasta 100 páginas por fuente y 1.000 resultados en Actions. Un error, un límite con datos pendientes o una página repetida sin progreso deja un aviso en el parte y salida 1. No se reintenta automáticamente. La paginación puede cambiar si hay actividad simultánea.

## Weekly executive summary

The scheduled Monday deadline at 09:00 Europe/Madrid adds a weekly section to the same private daily file. Catch-up follows the resolved deadline. Manual runs and other weekdays make no traffic or job requests. The existing timer and file reservation rules are unchanged. A manual Monday write can reserve that day's file before the scheduled report.

- Daily decisions include all open issues and PRs. Closed issues, contributions, recovery checks, release blockers and Actions failures have separate sections. Recovery checks use recognized issue-triage dispatches on main. Success only confirms the run completed successfully. Version-like PR titles flag possible open proposals without printing the title. A failed release run is historical evidence. Verify current state before acting. No release is authorized by this report.
- Monday uses one paginated Actions list for seven Madrid deadlines (167, 168 or 169 hours). The daily section filters the final day. The CLI runs count covers the entire queried window. The optional sibling module `../metrics/main.mjs` and its dependency `../github.mjs` enable collectMetrics. Its reader reuses up to the first 100 in-window runs in API order and fetches up to three job pages per latest attempt. Sample counts describe only those runs. Started AI steps do not measure tokens, billing or savings.
- Two additional GETs read views and clones with repository traffic access. Each compares counts for the seven complete UTC days before the deadline with the preceding seven. No daily unique counts are summed. Missing comparison days suppress the change. Missing current days, failed sources or an unavailable metrics module mark the report incomplete and return status 1 while preserving daily output. No local history is required.
- The script remains portable as a single file. Simulation prints diagnostics only. The optional integration tests require 14 daily buckets from each traffic endpoint and keep counts out of fixtures and logs.

```sh
node --test .github/maintainer/digest/main.test.mjs
DIGEST_LIVE=1 node --test .github/maintainer/digest/traffic.test.mjs
node .github/maintainer/digest/main.mjs --dry-run --scheduled
```

To roll back, point DIGEST_SCRIPT in the private environment file to the previous trusted daily script and simulate it with --dry-run --scheduled before the next deadline. Keep the existing directory and reports. The timer needs no changes.

## Activación en Linux

Usa el mismo usuario que ejecutará el temporizador. Elige una carpeta privada dedicada dentro de tu vault, fuera de cualquier repositorio, con soporte de enlaces duros. Sustituye la ruta de ejemplo. Desde la raíz de la copia estable, comprueba que Node y gh no dependan de funciones del shell.

```sh
command -v node gh
gh auth status --hostname github.com
export DIGEST_DIR="/ruta/absoluta/al/vault/Partes privados"
install -d -m 700 "$DIGEST_DIR" "$HOME/.config/icloud-mcp"
install -d "$HOME/.config/systemd/user"
(
  umask 077
  printf 'DIGEST_DIR="%s"\nDIGEST_SCRIPT="%s"\nPATH="%s"\n' \
    "$DIGEST_DIR" "$PWD/.github/maintainer/digest/main.mjs" \
    "$(dirname "$(command -v node)"):$(dirname "$(command -v gh)"):/usr/bin:/bin" \
    > "$HOME/.config/icloud-mcp/digest.env"
)
install -m 644 .github/maintainer/digest/icloud-mcp-digest.{service,timer} "$HOME/.config/systemd/user/"
systemd-analyze calendar '*-*-* 09:00:00 Europe/Madrid'
systemd-analyze --user verify "$HOME/.config/systemd/user/icloud-mcp-digest."{service,timer}
systemctl --user daemon-reload
systemctl --user enable --now icloud-mcp-digest.timer
systemctl --user list-timers icloud-mcp-digest.timer
```

El servicio usa `--write --scheduled`. Si ya estaba instalado, vuelve a copiar la unidad de servicio y ejecuta `systemctl --user daemon-reload`. Simula con `node .github/maintainer/digest/main.mjs --dry-run --scheduled`.

Al reactivarse, el temporizador recupera solo el último vencimiento perdido. Por ejemplo, a las 08:59 genera el parte de ayer y a partir de las 09:00 genera el de hoy. Para ejecutarlo sin sesión abierta comprueba si el gestor de usuario permanece activo con `loginctl show-user "$USER" -p Linger`. Verifica el resultado con `journalctl --user -u icloud-mcp-digest.service -n 10`.

Para generar el parte manualmente usa `node .github/maintainer/digest/main.mjs --write` con DIGEST_DIR exportada. Exige una carpeta propia sin acceso de grupo ni de otros usuarios. Crea `icloud-mcp-AAAA-MM-DD.md` con permisos 0600 según la fecha de Madrid. Conserva cualquier fichero existente. Si el parte está incompleto, corrige el acceso y mueve el fichero a otra carpeta privada antes de regenerarlo. Para regenerar el último parte programado añade `--scheduled`. Sin esa opción la ventana termina a la hora de la nueva ejecución y el parte manual ocupa el fichero de hoy.

## Pausa y retirada

Pausa con `systemctl --user disable --now icloud-mcp-digest.timer`. Para retirar también la configuración, ejecuta lo siguiente. Los partes ya generados se conservan.

```sh
systemctl --user stop icloud-mcp-digest.service
rm "$HOME/.config/systemd/user/icloud-mcp-digest."{service,timer} "$HOME/.config/icloud-mcp/digest.env"
systemctl --user daemon-reload
```
