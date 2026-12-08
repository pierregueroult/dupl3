IDENTIFICATION DIVISION.
PROGRAM-ID. SPENDING.
*> Reads a postings file (P,accountId,amount,date per line) given as first
*> argument and a month (YYYY-MM) as second argument, and prints one
*> "accountId,total" line per account for the postings dated in that month,
*> sorted by accountId. Deterministic fixed-point arithmetic.
ENVIRONMENT DIVISION.
INPUT-OUTPUT SECTION.
FILE-CONTROL.
    SELECT POSTINGS-FILE ASSIGN TO WS-FILE-NAME
        ORGANIZATION IS LINE SEQUENTIAL.
DATA DIVISION.
FILE SECTION.
FD  POSTINGS-FILE.
01  POSTING-REC                 PIC X(512).
WORKING-STORAGE SECTION.
01  WS-FILE-NAME                PIC X(512).
01  WS-MONTH                    PIC X(7).
01  WS-EOF                      PIC X VALUE "N".
01  WS-TAG                      PIC X.
01  WS-ACCT                     PIC X(64).
01  WS-AMT-STR                  PIC X(64).
01  WS-DATE                     PIC X(16).
01  WS-AMT                      PIC S9(12)V9(4).
01  WS-COUNT                    PIC 9(4) COMP-5 VALUE 0.
01  WS-I                        PIC 9(4) COMP-5.
01  WS-J                        PIC 9(4) COMP-5.
01  WS-OUT                      PIC -(15)9.9999.
01  WS-HOLD                     PIC X(128).
01  ACCT-TABLE.
    02  ACCT-ENTRY OCCURS 1000 TIMES.
        03  T-ACCT-ID           PIC X(64).
        03  T-BAL               PIC S9(15)V9(4) VALUE 0.
PROCEDURE DIVISION.
    ACCEPT WS-FILE-NAME FROM ARGUMENT-VALUE
    ACCEPT WS-MONTH FROM ARGUMENT-VALUE
    OPEN INPUT POSTINGS-FILE
    PERFORM UNTIL WS-EOF = "Y"
        READ POSTINGS-FILE
            AT END MOVE "Y" TO WS-EOF
            NOT AT END PERFORM ADD-POSTING
        END-READ
    END-PERFORM
    CLOSE POSTINGS-FILE
    PERFORM SORT-TABLE
    PERFORM VARYING WS-I FROM 1 BY 1 UNTIL WS-I > WS-COUNT
        MOVE T-BAL(WS-I) TO WS-OUT
        DISPLAY FUNCTION TRIM(T-ACCT-ID(WS-I)) "," FUNCTION TRIM(WS-OUT)
    END-PERFORM
    STOP RUN.

ADD-POSTING.
    UNSTRING POSTING-REC DELIMITED BY ","
        INTO WS-TAG WS-ACCT WS-AMT-STR WS-DATE
    IF WS-TAG = "P" AND WS-DATE(1:7) = WS-MONTH
        MOVE FUNCTION NUMVAL(WS-AMT-STR) TO WS-AMT
        MOVE 0 TO WS-I
        PERFORM UNTIL WS-I >= WS-COUNT
                   OR FUNCTION TRIM(WS-ACCT) = FUNCTION TRIM(T-ACCT-ID(WS-I + 1))
            ADD 1 TO WS-I
        END-PERFORM
        IF WS-I >= WS-COUNT
            IF WS-COUNT >= 1000
                DISPLAY "too many distinct keys (max 1000)" UPON SYSERR
                MOVE 2 TO RETURN-CODE
                STOP RUN
            END-IF
            ADD 1 TO WS-COUNT
            MOVE WS-ACCT TO T-ACCT-ID(WS-COUNT)
            MOVE 0 TO T-BAL(WS-COUNT)
        END-IF
        ADD WS-AMT TO T-BAL(WS-I + 1) ON SIZE ERROR
            DISPLAY "balance overflow" UPON SYSERR
            MOVE 3 TO RETURN-CODE
            STOP RUN
        END-ADD
    END-IF.

SORT-TABLE.
    PERFORM VARYING WS-I FROM 1 BY 1 UNTIL WS-I >= WS-COUNT
        PERFORM VARYING WS-J FROM 1 BY 1 UNTIL WS-J > WS-COUNT - WS-I
            IF FUNCTION TRIM(T-ACCT-ID(WS-J)) > FUNCTION TRIM(T-ACCT-ID(WS-J + 1))
                MOVE ACCT-ENTRY(WS-J) TO WS-HOLD
                MOVE ACCT-ENTRY(WS-J + 1) TO ACCT-ENTRY(WS-J)
                MOVE WS-HOLD TO ACCT-ENTRY(WS-J + 1)
            END-IF
        END-PERFORM
    END-PERFORM.
