{{/* Env map -> container env. Values may use {{ .Values.x }} templates. */}}
{{- define "exporter.env" -}}
{{- $root := .root -}}
{{- range $k, $v := .env }}
- name: {{ $k }}
  value: {{ tpl (toString $v) $root | quote }}
{{- end }}
{{- end }}

{{- define "exporter.secretEnvFrom" -}}
- secretRef:
    name: {{ .Values.externalSecret.secretName }}
{{- end }}

{{- define "exporter.labels" -}}
app.kubernetes.io/name: exporter
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}
