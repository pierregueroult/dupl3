IDENTIFICATION DIVISION.
PROGRAM-ID. SUMMARY.
*> Reads a combined ledger file given as first argument:
*>   A,accountId,type   (type in Asset|Liability|Income|Expense|Equity)
*>   P,accountId,amount (one per posting)
*> Prints key,balance lines: assets, liabilities, equity, income (positive),
*> expenses (positive) and netWorth (= assets + liabilities, liabilities being
*> credit-negative). Deterministic fixed-point arithmetic. The third field is
*> the type on A lines and the amount on P lines: it is wide enough for any
*> amount ("-999999999999.9999" is 18 characters).
ENVIRONMENT DIVISION.
INPUT-OUTPUT SECTION.
FILE-CONTROL.
    SELECT LEDGER-FILE ASSIGN TO WS-FILE-NAME
        ORGANIZATION IS LINE SEQUENTIAL.
DATA DIVISION.
FILE SECTION.
FD  LEDGER-FILE.
01  LEDGER-REC                  PIC X(512).
WORKING-STORAGE SECTION.
01  WS-FILE-NAME                PIC X(512).
01  WS-EOF                      PIC X VALUE "N".
01  WS-TAG                      PIC X.
01  WS-ACCT                     PIC X(64).
01  WS-TYPE                     PIC X(64).
01  WS-AMT                      PIC S9(12)V9(4).
01  WS-COUNT                    PIC 9(4) COMP-5 VALUE 0.
01  WS-I                        PIC 9(4) COMP-5.
01  T-ASSETS                    PIC S9(15)V9(4) VALUE 0.
01  T-LIAB                      PIC S9(15)V9(4) VALUE 0.
01  T-EQUITY                    PIC S9(15)V9(4) VALUE 0.
01  T-INCOME                    PIC S9(15)V9(4) VALUE 0.
01  T-EXPENSE                   PIC S9(15)V9(4) VALUE 0.
01  WS-OUT                      PIC -(15)9.9999.
01  ACCT-TABLE.
    02  ACCT-ENTRY OCCURS 1000 TIMES.
        03  T-ID                PIC X(64).
        03  T-TYPE              PIC X.
PROCEDURE DIVISION.
    ACCEPT WS-FILE-NAME FROM ARGUMENT-VALUE
    OPEN INPUT LEDGER-FILE
    PERFORM UNTIL WS-EOF = "Y"
        READ LEDGER-FILE
            AT END MOVE "Y" TO WS-EOF
            NOT AT END PERFORM HANDLE-LINE
        END-READ
    END-PERFORM
    CLOSE LEDGER-FILE
    MOVE T-ASSETS TO WS-OUT
    DISPLAY "assets," FUNCTION TRIM(WS-OUT)
    MOVE T-LIAB TO WS-OUT
    DISPLAY "liabilities," FUNCTION TRIM(WS-OUT)
    MOVE T-EQUITY TO WS-OUT
    DISPLAY "equity," FUNCTION TRIM(WS-OUT)
    COMPUTE WS-OUT = -T-INCOME
    DISPLAY "income," FUNCTION TRIM(WS-OUT)
    MOVE T-EXPENSE TO WS-OUT
    DISPLAY "expenses," FUNCTION TRIM(WS-OUT)
    COMPUTE WS-OUT = T-ASSETS + T-LIAB
    DISPLAY "netWorth," FUNCTION TRIM(WS-OUT)
    STOP RUN.

HANDLE-LINE.
    UNSTRING LEDGER-REC DELIMITED BY "," INTO WS-TAG WS-ACCT WS-TYPE
    IF WS-TAG = "A"
        IF WS-COUNT >= 1000
            DISPLAY "too many accounts (max 1000)" UPON SYSERR
            MOVE 2 TO RETURN-CODE
            STOP RUN
        END-IF
        ADD 1 TO WS-COUNT
        MOVE WS-ACCT TO T-ID(WS-COUNT)
        MOVE FUNCTION UPPER-CASE(WS-TYPE) TO WS-TYPE
        EVALUATE WS-TYPE(1:2)
            WHEN "AS" MOVE "A" TO T-TYPE(WS-COUNT)
            WHEN "LI" MOVE "L" TO T-TYPE(WS-COUNT)
            WHEN "EQ" MOVE "Q" TO T-TYPE(WS-COUNT)
            WHEN "IN" MOVE "I" TO T-TYPE(WS-COUNT)
            WHEN "EX" MOVE "X" TO T-TYPE(WS-COUNT)
            WHEN OTHER MOVE "?" TO T-TYPE(WS-COUNT)
        END-EVALUATE
    ELSE
        MOVE FUNCTION NUMVAL(WS-TYPE) TO WS-AMT
        MOVE 0 TO WS-I
        PERFORM UNTIL WS-I >= WS-COUNT
                   OR FUNCTION TRIM(WS-ACCT) = FUNCTION TRIM(T-ID(WS-I + 1))
            ADD 1 TO WS-I
        END-PERFORM
        IF WS-I >= WS-COUNT
            DISPLAY "posting on an undeclared account" UPON SYSERR
            MOVE 4 TO RETURN-CODE
            STOP RUN
        END-IF
        EVALUATE T-TYPE(WS-I + 1)
            WHEN "A" ADD WS-AMT TO T-ASSETS
            WHEN "L" ADD WS-AMT TO T-LIAB
            WHEN "Q" ADD WS-AMT TO T-EQUITY
            WHEN "I" ADD WS-AMT TO T-INCOME
            WHEN "X" ADD WS-AMT TO T-EXPENSE
        END-EVALUATE
    END-IF.
