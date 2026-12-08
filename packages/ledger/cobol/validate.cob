IDENTIFICATION DIVISION.
PROGRAM-ID. VALIDATE.
*> Versioned, deterministic journal-entry validation. Input file (arg 1):
*>   V1
*>   ENTRY,<entryId>
*>   POST,<accountId>,<amount>
*>   ...
*>   END
*> Output on stdout:
*>   V1
*>   STATUS OK|UNBALANCED|INVALID_AMOUNT|OVERFLOW|INVALID_INPUT
*>   POSTINGS <n>
*>   DIFF <amount>     (only when UNBALANCED)
*>   REASON <text>     (only on errors)
*> Pure computation: no database, no persistent state, fixed-point only.
ENVIRONMENT DIVISION.
INPUT-OUTPUT SECTION.
FILE-CONTROL.
    SELECT ENTRY-FILE ASSIGN TO WS-FILE-NAME
        ORGANIZATION IS LINE SEQUENTIAL.
DATA DIVISION.
FILE SECTION.
FD  ENTRY-FILE.
01  ENTRY-REC                   PIC X(512).
WORKING-STORAGE SECTION.
01  WS-FILE-NAME                PIC X(512).
01  WS-EOF                      PIC X VALUE "N".
01  WS-LINE                     PIC X(512).
01  WS-CMD                      PIC X(8).
01  WS-ACCT                     PIC X(64).
01  WS-AMT-STR                  PIC X(64).
01  WS-AMT                      PIC S9(12)V9(4).
01  WS-TOTAL                    PIC S9(17)V9(4) VALUE 0.
01  WS-COUNT                    PIC 9(4) COMP-5 VALUE 0.
01  WS-STATUS                   PIC X(16) VALUE "OK".
01  WS-REASON                   PIC X(64).
01  WS-DIFF                     PIC -(13)9.9999.
01  WS-I                        PIC 9(4) COMP-5.
01  WS-LEN                      PIC 9(4) COMP-5.
01  WS-CH                       PIC X.
01  WS-DOT                      PIC 9 VALUE 0.
01  WS-DIGITS                   PIC 9(2) COMP-5 VALUE 0.
01  WS-INT-DIGITS               PIC 9(4) COMP-5 VALUE 0.
01  WS-FRAC-DIGITS              PIC 9(4) COMP-5 VALUE 0.
01  WS-SIGN                     PIC X VALUE " ".
01  WS-NUM-OK                   PIC X VALUE "Y".
PROCEDURE DIVISION.
    ACCEPT WS-FILE-NAME FROM ARGUMENT-VALUE
    OPEN INPUT ENTRY-FILE
    READ ENTRY-FILE
        AT END MOVE "Y" TO WS-EOF
        NOT AT END
            IF FUNCTION TRIM(ENTRY-REC) NOT = "V1"
                MOVE "INVALID_INPUT" TO WS-STATUS
                MOVE "bad version line" TO WS-REASON
            END-IF
    END-READ
    PERFORM UNTIL WS-EOF = "Y" OR WS-STATUS NOT = "OK"
        READ ENTRY-FILE
            AT END MOVE "Y" TO WS-EOF
            NOT AT END PERFORM HANDLE-LINE
        END-READ
    END-PERFORM
    CLOSE ENTRY-FILE
    IF WS-STATUS = "OK"
        IF WS-COUNT < 2
            MOVE "INVALID_INPUT" TO WS-STATUS
            MOVE "needs at least two postings" TO WS-REASON
        ELSE
            IF WS-TOTAL NOT = 0
                MOVE "UNBALANCED" TO WS-STATUS
            END-IF
        END-IF
    END-IF
    DISPLAY "V1"
    DISPLAY "STATUS " FUNCTION TRIM(WS-STATUS)
    DISPLAY "POSTINGS " WS-COUNT
    IF WS-STATUS = "UNBALANCED"
        MOVE WS-TOTAL TO WS-DIFF
        DISPLAY "DIFF " FUNCTION TRIM(WS-DIFF)
    END-IF
    IF WS-STATUS NOT = "OK" AND WS-STATUS NOT = "UNBALANCED"
        DISPLAY "REASON " FUNCTION TRIM(WS-REASON)
    END-IF
    STOP RUN.

HANDLE-LINE.
    MOVE FUNCTION TRIM(ENTRY-REC) TO WS-LINE
    IF WS-LINE = SPACES
        EXIT PARAGRAPH
    END-IF
    MOVE SPACES TO WS-CMD WS-ACCT WS-AMT-STR
    UNSTRING WS-LINE DELIMITED BY "," INTO WS-CMD WS-ACCT WS-AMT-STR
    IF WS-CMD = "ENTRY" OR WS-CMD = "END"
        EXIT PARAGRAPH
    END-IF
    IF WS-CMD NOT = "POST"
        MOVE "INVALID_INPUT" TO WS-STATUS
        MOVE "unknown command" TO WS-REASON
        EXIT PARAGRAPH
    END-IF
    PERFORM CHECK-AMT
    IF WS-NUM-OK = "N"
        MOVE "INVALID_AMOUNT" TO WS-STATUS
        MOVE FUNCTION TRIM(WS-AMT-STR) TO WS-REASON
        EXIT PARAGRAPH
    END-IF
    IF WS-INT-DIGITS > 12
        MOVE "OVERFLOW" TO WS-STATUS
        MOVE FUNCTION TRIM(WS-AMT-STR) TO WS-REASON
        EXIT PARAGRAPH
    END-IF
    ADD 1 TO WS-COUNT
    MOVE FUNCTION NUMVAL(FUNCTION TRIM(WS-AMT-STR)) TO WS-AMT
    ADD WS-AMT TO WS-TOTAL ON SIZE ERROR
        MOVE "OVERFLOW" TO WS-STATUS
        MOVE "total overflow" TO WS-REASON
    END-ADD.

*> Accepts an optional leading '-', at least one integer digit and, after an
*> optional single '.', 1 to 4 fractional digits ("1." and ".5" are refused,
*> like the TypeScript reference). Sets WS-NUM-OK to "N" on anything else.
CHECK-AMT.
    MOVE "Y" TO WS-NUM-OK
    MOVE 0 TO WS-DOT WS-DIGITS WS-INT-DIGITS WS-FRAC-DIGITS
    MOVE " " TO WS-SIGN
    MOVE FUNCTION LENGTH(FUNCTION TRIM(WS-AMT-STR)) TO WS-LEN
    PERFORM VARYING WS-I FROM 1 BY 1 UNTIL WS-I > WS-LEN OR WS-NUM-OK = "N"
        MOVE WS-AMT-STR(WS-I:1) TO WS-CH
        IF WS-CH = "-"
            IF WS-I NOT = 1 OR WS-SIGN NOT = SPACE
                MOVE "N" TO WS-NUM-OK
            END-IF
            MOVE "-" TO WS-SIGN
        ELSE
            IF WS-CH = "."
                IF WS-DOT = 1
                    MOVE "N" TO WS-NUM-OK
                END-IF
                MOVE 1 TO WS-DOT
            ELSE
                IF WS-CH >= "0" AND WS-CH <= "9"
                    ADD 1 TO WS-DIGITS
                    IF WS-DOT = 1
                        ADD 1 TO WS-FRAC-DIGITS
                    ELSE
                        ADD 1 TO WS-INT-DIGITS
                    END-IF
                ELSE
                    MOVE "N" TO WS-NUM-OK
                END-IF
            END-IF
        END-IF
    END-PERFORM
    IF WS-DIGITS = 0 OR WS-INT-DIGITS = 0
        MOVE "N" TO WS-NUM-OK
    END-IF
    IF WS-DOT = 1 AND WS-FRAC-DIGITS = 0
        MOVE "N" TO WS-NUM-OK
    END-IF
    IF WS-FRAC-DIGITS > 4
        MOVE "N" TO WS-NUM-OK
    END-IF.
