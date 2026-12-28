package com.lusor.agent;

import java.io.BufferedReader;
import java.io.IOException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Pure-Java strict JSON parser, serializer, and bounded NDJSON line reader.
 *
 * Keeps zero dependency on {@code org.json} so daemon protocol framing and validation
 * execute identically on Android ART and on a host JVM.
 */
final class DaemonJson {

    static final int MAX_JSON_DEPTH = 32;
    static final Object JSON_NULL = new Object();

    private DaemonJson() {}

    static final class JsonNumber {
        final String raw;

        JsonNumber(String raw) {
            this.raw = raw;
        }
    }

    /** Wrapper for a pre-serialized JSON value emitted verbatim without re-escaping. */
    static final class RawJson {
        final String json;

        RawJson(String json) {
            if (json == null || json.isEmpty()) {
                throw new IllegalArgumentException("raw JSON cannot be empty");
            }
            this.json = json;
        }
    }

    static final class InvalidJsonException extends Exception {
        InvalidJsonException() {
            super("invalid JSON request");
        }
    }

    static final class LineResult {
        final String line;
        final boolean eof;
        final boolean tooLong;

        LineResult(String line, boolean eof, boolean tooLong) {
            this.line = line;
            this.eof = eof;
            this.tooLong = tooLong;
        }
    }

    static LineResult readBoundedLine(BufferedReader reader, int maxChars) throws IOException {
        StringBuilder sb = new StringBuilder();
        boolean tooLong = false;
        boolean sawAny = false;
        boolean pendingCr = false;
        int ch;
        while ((ch = reader.read()) != -1) {
            sawAny = true;
            if (ch == '\n') {
                pendingCr = false;
                break;
            }
            if (!tooLong) {
                if (pendingCr) {
                    if (sb.length() < maxChars) {
                        sb.append('\r');
                    } else {
                        tooLong = true;
                        sb.setLength(0);
                    }
                    pendingCr = false;
                }
                if (!tooLong) {
                    if (ch == '\r') {
                        pendingCr = true;
                    } else if (sb.length() < maxChars) {
                        sb.append((char) ch);
                    } else {
                        tooLong = true;
                        sb.setLength(0);
                    }
                }
            }
        }
        if (!sawAny) return new LineResult(null, true, false);
        if (!tooLong && pendingCr) {
            if (sb.length() < maxChars) {
                sb.append('\r');
            } else {
                tooLong = true;
                sb.setLength(0);
            }
        }
        if (tooLong) return new LineResult(null, false, true);
        return new LineResult(sb.toString(), false, false);
    }

    static boolean isBlankJsonWhitespace(String line) {
        for (int i = 0; i < line.length(); i++) {
            if (!isJsonWhitespace(line.charAt(i))) return false;
        }
        return true;
    }

    private static boolean isJsonWhitespace(char c) {
        return c == ' ' || c == '\t';
    }

    static Map<String, Object> parseStrictObject(String input) throws InvalidJsonException {
        return new StrictJsonParser(input).parseRootObject();
    }

    static String stringify(Object value) {
        StringBuilder sb = new StringBuilder();
        writeValue(sb, value);
        return sb.toString();
    }

    @SuppressWarnings("unchecked")
    private static void writeValue(StringBuilder sb, Object value) {
        if (value == null || value == JSON_NULL) {
            sb.append("null");
        } else if (value instanceof RawJson) {
            sb.append(((RawJson) value).json);
        } else if (value instanceof String) {
            writeString(sb, (String) value);
        } else if (value instanceof Boolean) {
            sb.append(((Boolean) value) ? "true" : "false");
        } else if (value instanceof Integer || value instanceof Long || value instanceof Short || value instanceof Byte) {
            sb.append(value.toString());
        } else if (value instanceof Float) {
            float f = (Float) value;
            if (!Float.isFinite(f)) {
                throw new IllegalArgumentException("non-finite float in JSON output");
            }
            sb.append(f == 0f ? "0.0" : Float.toString(f));
        } else if (value instanceof Double) {
            double d = (Double) value;
            if (!Double.isFinite(d)) {
                throw new IllegalArgumentException("non-finite double in JSON output");
            }
            sb.append(d == 0.0 ? "0.0" : Double.toString(d));
        } else if (value instanceof Map<?, ?>) {
            sb.append('{');
            boolean first = true;
            for (Map.Entry<?, ?> entry : ((Map<?, ?>) value).entrySet()) {
                if (!(entry.getKey() instanceof String)) {
                    throw new IllegalArgumentException("JSON object keys must be strings");
                }
                if (!first) sb.append(',');
                first = false;
                writeString(sb, (String) entry.getKey());
                sb.append(':');
                writeValue(sb, entry.getValue());
            }
            sb.append('}');
        } else if (value instanceof List<?>) {
            sb.append('[');
            boolean first = true;
            for (Object item : (List<Object>) value) {
                if (!first) sb.append(',');
                first = false;
                writeValue(sb, item);
            }
            sb.append(']');
        } else {
            throw new IllegalArgumentException("unsupported JSON value type: " + value.getClass().getName());
        }
    }

    private static void writeString(StringBuilder sb, String s) {
        sb.append('"');
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"':
                    sb.append("\\\"");
                    break;
                case '\\':
                    sb.append("\\\\");
                    break;
                case '\b':
                    sb.append("\\b");
                    break;
                case '\f':
                    sb.append("\\f");
                    break;
                case '\n':
                    sb.append("\\n");
                    break;
                case '\r':
                    sb.append("\\r");
                    break;
                case '\t':
                    sb.append("\\t");
                    break;
                default:
                    if (c < 0x20) {
                        sb.append(String.format("\\u%04x", (int) c));
                    } else {
                        sb.append(c);
                    }
                    break;
            }
        }
        sb.append('"');
    }

    private static final class StrictJsonParser {
        private final String s;
        private final int len;
        private int pos;

        StrictJsonParser(String s) {
            this.s = s;
            this.len = s.length();
        }

        Map<String, Object> parseRootObject() throws InvalidJsonException {
            skipWs();
            if (pos >= len || s.charAt(pos) != '{') {
                throw new InvalidJsonException();
            }
            Map<String, Object> obj = parseObject(0);
            skipWs();
            if (pos != len) {
                throw new InvalidJsonException();
            }
            return obj;
        }

        private void skipWs() {
            while (pos < len && isJsonWhitespace(s.charAt(pos))) {
                pos++;
            }
        }

        private Map<String, Object> parseObject(int depth) throws InvalidJsonException {
            if (depth > MAX_JSON_DEPTH) throw new InvalidJsonException();
            pos++;
            skipWs();
            Map<String, Object> map = new LinkedHashMap<>();
            if (pos < len && s.charAt(pos) == '}') {
                pos++;
                return map;
            }
            while (true) {
                if (pos >= len || s.charAt(pos) != '"') throw new InvalidJsonException();
                String key = parseString();
                if (map.containsKey(key)) throw new InvalidJsonException();
                skipWs();
                if (pos >= len || s.charAt(pos) != ':') throw new InvalidJsonException();
                pos++;
                skipWs();
                Object val = parseValue(depth + 1);
                map.put(key, val);
                skipWs();
                if (pos >= len) throw new InvalidJsonException();
                char next = s.charAt(pos++);
                if (next == '}') return map;
                if (next != ',') throw new InvalidJsonException();
                skipWs();
            }
        }

        private List<Object> parseArray(int depth) throws InvalidJsonException {
            if (depth > MAX_JSON_DEPTH) throw new InvalidJsonException();
            pos++;
            skipWs();
            List<Object> list = new ArrayList<>();
            if (pos < len && s.charAt(pos) == ']') {
                pos++;
                return list;
            }
            while (true) {
                list.add(parseValue(depth + 1));
                skipWs();
                if (pos >= len) throw new InvalidJsonException();
                char next = s.charAt(pos++);
                if (next == ']') return list;
                if (next != ',') throw new InvalidJsonException();
                skipWs();
            }
        }

        private Object parseValue(int depth) throws InvalidJsonException {
            if (pos >= len) throw new InvalidJsonException();
            char c = s.charAt(pos);
            switch (c) {
                case '{':
                    return parseObject(depth);
                case '[':
                    return parseArray(depth);
                case '"':
                    return parseString();
                case 't':
                    expectLiteral("true");
                    return Boolean.TRUE;
                case 'f':
                    expectLiteral("false");
                    return Boolean.FALSE;
                case 'n':
                    expectLiteral("null");
                    return JSON_NULL;
                default:
                    if (c == '-' || (c >= '0' && c <= '9')) {
                        return parseNumber();
                    }
                    throw new InvalidJsonException();
            }
        }

        private void expectLiteral(String lit) throws InvalidJsonException {
            if (pos + lit.length() > len || !s.regionMatches(pos, lit, 0, lit.length())) {
                throw new InvalidJsonException();
            }
            pos += lit.length();
        }

        private String parseString() throws InvalidJsonException {
            pos++;
            StringBuilder sb = new StringBuilder();
            while (pos < len) {
                char c = s.charAt(pos++);
                if (c == '"') return sb.toString();
                if (c < 0x20) throw new InvalidJsonException();
                if (c == '\\') {
                    if (pos >= len) throw new InvalidJsonException();
                    char esc = s.charAt(pos++);
                    switch (esc) {
                        case '"':
                            sb.append('"');
                            break;
                        case '\\':
                            sb.append('\\');
                            break;
                        case '/':
                            sb.append('/');
                            break;
                        case 'b':
                            sb.append('\b');
                            break;
                        case 'f':
                            sb.append('\f');
                            break;
                        case 'n':
                            sb.append('\n');
                            break;
                        case 'r':
                            sb.append('\r');
                            break;
                        case 't':
                            sb.append('\t');
                            break;
                        case 'u':
                            if (pos + 4 > len) throw new InvalidJsonException();
                            int code = 0;
                            for (int i = 0; i < 4; i++) {
                                int d = hexDigit(s.charAt(pos++));
                                if (d < 0) throw new InvalidJsonException();
                                code = (code << 4) | d;
                            }
                            sb.append((char) code);
                            break;
                        default:
                            throw new InvalidJsonException();
                    }
                } else {
                    sb.append(c);
                }
            }
            throw new InvalidJsonException();
        }

        private JsonNumber parseNumber() throws InvalidJsonException {
            int start = pos;
            if (s.charAt(pos) == '-') {
                pos++;
                if (pos >= len) throw new InvalidJsonException();
            }
            char first = s.charAt(pos);
            if (first == '0') {
                pos++;
                if (pos < len && isDigit(s.charAt(pos))) throw new InvalidJsonException();
            } else if (first >= '1' && first <= '9') {
                pos++;
                while (pos < len && isDigit(s.charAt(pos))) pos++;
            } else {
                throw new InvalidJsonException();
            }
            if (pos < len && s.charAt(pos) == '.') {
                pos++;
                if (pos >= len || !isDigit(s.charAt(pos))) throw new InvalidJsonException();
                while (pos < len && isDigit(s.charAt(pos))) pos++;
            }
            if (pos < len && (s.charAt(pos) == 'e' || s.charAt(pos) == 'E')) {
                pos++;
                if (pos < len && (s.charAt(pos) == '+' || s.charAt(pos) == '-')) pos++;
                if (pos >= len || !isDigit(s.charAt(pos))) throw new InvalidJsonException();
                while (pos < len && isDigit(s.charAt(pos))) pos++;
            }
            return new JsonNumber(s.substring(start, pos));
        }

        private static boolean isDigit(char c) {
            return c >= '0' && c <= '9';
        }

        private static int hexDigit(char c) {
            if (c >= '0' && c <= '9') return c - '0';
            if (c >= 'a' && c <= 'f') return 10 + (c - 'a');
            if (c >= 'A' && c <= 'F') return 10 + (c - 'A');
            return -1;
        }
    }
}
