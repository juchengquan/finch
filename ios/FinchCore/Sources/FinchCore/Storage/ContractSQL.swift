import Foundation

/// The SQL text rules the contract compares by (plans/2026-12-15-contract-and-versions-design.md
/// §6.4, §6.5). The web's `contract-sql.ts` implements the same rules character for
/// character: both engines' shape fingerprints must be byte-equal, so every rule is written
/// over ASCII only and copies any other character through unchanged. Both run the shared
/// vector in `contract/fixtures/sql-normalise.json`.
public enum ContractSQL {
    private static let ws: Set<Unicode.Scalar> = [" ", "\t", "\n", "\r", "\u{0C}", "\u{0B}"]
    private static let tight: Set<Unicode.Scalar> = ["(", ")", ",", ";"]

    private static func isSimpleIdent(_ s: [Unicode.Scalar]) -> Bool {
        guard let first = s.first, first.isASCII, first == "_" || (first.properties.isAlphabetic) else { return false }
        return s.allSatisfy { $0.isASCII && ($0 == "_" || $0.properties.isAlphabetic || ("0"..."9").contains($0)) }
    }

    private static func isIdentChar(_ c: Unicode.Scalar) -> Bool {
        c.isASCII && (c == "_" || c == "$" || c.properties.isAlphabetic || ("0"..."9").contains(c))
    }

    /// Normalise SQL for comparison: comments removed; a double-quoted identifier that needs
    /// no quotes loses them; each run of ASCII whitespace becomes one space, none kept beside
    /// `(`, `)`, `,` or `;` nor at either end; a leading `CREATE … IF NOT EXISTS` loses its
    /// `IF NOT EXISTS`. String literals are copied exactly.
    public static func normalise(_ sql: String) -> String {
        let s = Array(sql.unicodeScalars)
        var out: [Unicode.Scalar] = []
        var pendingSpace = false
        func emit(_ part: ArraySlice<Unicode.Scalar>) {
            guard let head = part.first else { return }
            if pendingSpace, let last = out.last, !tight.contains(last), !tight.contains(head) { out.append(" ") }
            pendingSpace = false
            out.append(contentsOf: part)
        }
        let n = s.count
        var i = 0
        while i < n {
            let c = s[i]
            if c == "-", i + 1 < n, s[i + 1] == "-" {
                while i < n, s[i] != "\n" { i += 1 }
                pendingSpace = true
            } else if c == "/", i + 1 < n, s[i + 1] == "*" {
                var j = i + 2
                while j + 1 < n, !(s[j] == "*" && s[j + 1] == "/") { j += 1 }
                i = j + 1 < n ? j + 2 : n
                pendingSpace = true
            } else if c == "'" {
                var j = i + 1
                while j < n {
                    if s[j] == "'" {
                        if j + 1 < n, s[j + 1] == "'" { j += 2; continue }
                        break
                    }
                    j += 1
                }
                emit(s[i..<min(j + 1, n)])
                i = j + 1
            } else if c == "\"" {
                var j = i + 1
                var name: [Unicode.Scalar] = []
                while j < n {
                    if s[j] == "\"" {
                        if j + 1 < n, s[j + 1] == "\"" { name.append("\""); j += 2; continue }
                        break
                    }
                    name.append(s[j])
                    j += 1
                }
                emit(isSimpleIdent(name) ? name[...] : s[i..<min(j + 1, n)])
                i = j + 1
            } else if ws.contains(c) {
                pendingSpace = true
                i += 1
            } else {
                emit([c][...])
                i += 1
            }
        }
        return dropIfNotExists(String(String.UnicodeScalarView(out)))
    }

    /// `CREATE (UNIQUE |VIRTUAL |TEMP |TEMPORARY )?(TABLE|INDEX|TRIGGER|VIEW) IF NOT EXISTS `,
    /// ASCII case-insensitive, as the web's regex.
    private static func dropIfNotExists(_ s: String) -> String {
        let scalars = Array(s.unicodeScalars)
        var i = 0
        func word(_ w: String) -> Bool {
            let ws = Array(w.unicodeScalars)
            guard i + ws.count <= scalars.count else { return false }
            for (k, c) in ws.enumerated() where asciiUpper(scalars[i + k]) != c { return false }
            i += ws.count
            return true
        }
        guard word("CREATE ") else { return s }
        for q in ["UNIQUE ", "VIRTUAL ", "TEMPORARY ", "TEMP "] {
            let save = i
            if word(q) { break }
            i = save
        }
        var matched = false
        for kind in ["TABLE ", "INDEX ", "TRIGGER ", "VIEW "] {
            let save = i
            if word(kind) { matched = true; break }
            i = save
        }
        guard matched else { return s }
        let prefixEnd = i
        guard word("IF NOT EXISTS ") else { return s }
        return String(String.UnicodeScalarView(scalars[..<prefixEnd] + scalars[i...]))
    }

    private static func asciiUpper(_ c: Unicode.Scalar) -> Unicode.Scalar {
        ("a"..."z").contains(c) ? Unicode.Scalar(c.value - 32)! : c
    }

    /// Every CHECK clause of a CREATE TABLE statement, normalised, as `CHECK(<expression>)`.
    /// Comments are gone before the search, so a comment quoting a CHECK never matches (§6.4).
    public static func checkClauses(_ createTableSQL: String) -> [String] {
        let s = Array(normalise(createTableSQL).unicodeScalars)
        var out: [String] = []
        var i = 0
        let check = Array("CHECK".unicodeScalars)
        while i < s.count {
            let c = s[i]
            if c == "'" { i = skipLiteral(s, i); continue }
            if i + 5 <= s.count, (0..<5).allSatisfy({ asciiUpper(s[i + $0]) == check[$0] }),
               i == 0 || !isIdentChar(s[i - 1]) {
                var j = i + 5
                if j < s.count, s[j] == " " { j += 1 }
                if j < s.count, s[j] == "(" {
                    let end = matchParen(s, j)
                    out.append("CHECK" + String(String.UnicodeScalarView(s[j...end])))
                    i = end + 1
                    continue
                }
            }
            i += 1
        }
        return out
    }

    private static func skipLiteral(_ s: [Unicode.Scalar], _ i: Int) -> Int {
        var j = i + 1
        while j < s.count {
            if s[j] == "'" {
                if j + 1 < s.count, s[j + 1] == "'" { j += 2; continue }
                return j + 1
            }
            j += 1
        }
        return s.count
    }

    private static func matchParen(_ s: [Unicode.Scalar], _ open: Int) -> Int {
        var depth = 0
        var i = open
        while i < s.count {
            let c = s[i]
            if c == "'" { i = skipLiteral(s, i); continue }
            if c == "(" { depth += 1 } else if c == ")" {
                depth -= 1
                if depth == 0 { return i }
            }
            i += 1
        }
        return s.count - 1
    }

    /// Lowercase hex of a string's UTF-8 bytes: the one spelling both engines share (§5.3).
    public static func hexUTF8(_ s: String) -> String {
        hex(Array(s.utf8))
    }

    static func hex(_ bytes: [UInt8]) -> String {
        let digits = Array("0123456789abcdef".unicodeScalars)
        var out = String.UnicodeScalarView()
        for b in bytes {
            out.append(digits[Int(b >> 4)])
            out.append(digits[Int(b & 0x0f)])
        }
        return String(out)
    }
}
