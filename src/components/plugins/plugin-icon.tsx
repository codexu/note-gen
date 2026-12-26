import { createElement } from 'react'
import {
  Bookmark, CalendarDays, ChartNoAxesCombined, FileInput, Files,
  FlaskConical, LayoutTemplate, Link, ListChecks, Puzzle, RefreshCw, Shuffle,
  Search, Plus, Minus, Trash2, Pencil, Copy, Check, X, FileText, Folder, FolderOpen,
  Star, Pin, Tag, Settings, MoreHorizontal, ArrowUp, ArrowDown, Download, Upload,
  ExternalLink, List, ListTodo, Table2, Columns3, Clock, BookOpen, Code, Sparkles,
  ArrowLeft, ArrowRight, Library, FileQuestion, Terminal, Eye, ListFilter, Save, RotateCcw, type LucideIcon,
} from 'lucide-react'

// Keep supported icons explicit so plugin manifests cannot import arbitrary modules.
const icons = new Map<string, LucideIcon>([
  ['bookmark', Bookmark],
  ['search', Search],
  ['eye', Eye],
  ['list-filter', ListFilter],
  ['save', Save],
  ['rotate-ccw', RotateCcw],
  ['plus', Plus],
  ['minus', Minus],
  ['trash-2', Trash2],
  ['pencil', Pencil],
  ['copy', Copy],
  ['check', Check],
  ['x', X],
  ['file-text', FileText],
  ['folder', Folder],
  ['folder-open', FolderOpen],
  ['star', Star],
  ['pin', Pin],
  ['tag', Tag],
  ['settings', Settings],
  ['more-horizontal', MoreHorizontal],
  ['arrow-up', ArrowUp],
  ['arrow-down', ArrowDown],
  ['arrow-left', ArrowLeft],
  ['arrow-right', ArrowRight],
  ['library', Library],
  ['file-question', FileQuestion],
  ['download', Download],
  ['upload', Upload],
  ['external-link', ExternalLink],
  ['list', List],
  ['list-todo', ListTodo],
  ['table-2', Table2],
  ['columns-3', Columns3],
  ['clock', Clock],
  ['book-open', BookOpen],
  ['code', Code],
  ['sparkles', Sparkles],
  ['calendar-days', CalendarDays],
  ['chart-no-axes-combined', ChartNoAxesCombined],
  ['file-input', FileInput],
  ['files', Files],
  ['flask-conical', FlaskConical],
  ['layout-template', LayoutTemplate],
  ['link', Link],
  ['list-checks', ListChecks],
  ['refresh-cw', RefreshCw],
  ['shuffle', Shuffle],
  ['terminal', Terminal],
])

export function getPluginIcon(name?: string): LucideIcon {
  return name ? icons.get(name) ?? Puzzle : Puzzle
}

export function PluginIcon({ name, ...props }: {
  name?: string
  className?: string
  'data-icon'?: 'inline-start' | 'inline-end'
}) {
  return createElement(getPluginIcon(name), { 'aria-hidden': true, ...props })
}
